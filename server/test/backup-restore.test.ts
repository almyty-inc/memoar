import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { PostgresArchiveStore } from "../src/postgres-archive-store.js";
import { TEST_CONTEXT, TEST_SESSION } from "./fixtures/archive.js";
import { countRows, dockerAvailable, PostgresFixture, queryRows, seedAccount, startPostgres, stopPostgres } from "./helpers/postgres.js";

const usePostgres = process.env.MEMOAR_TEST_POSTGRES !== "0" && dockerAvailable();
const suite = usePostgres ? describe : describe.skip;
const FIXTURE = new PostgresFixture("memoar-backup-test");

let dataSource: DataSource | null = null;
let store: PostgresArchiveStore;

const CONTEXT: TenantContext = TEST_CONTEXT;
const SESSION_ID = "0191cafe-0000-7000-8000-00000000ba01";
/** Inside the container, where the client's version matches the server's. */
const URL_IN_CONTAINER = "postgres://memoar:contract@127.0.0.1:5432/memoar";
const BACKUP_DIR = "/tmp/memoar-backups";

/**
 * Runs one of the deploy scripts inside the database's own container.
 *
 * That is how a backup is actually taken against a container deployment —
 * `docker compose exec postgres` — and it is the only way the client and the
 * server are guaranteed to be the same major version, which backup.sh now
 * insists on.
 */
function script(name: string, args: string[]): string {
  return execFileSync("docker", ["exec", FIXTURE.container, "sh", `/tmp/${name}`, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Reads a file out of the container. */
function readInContainer(path: string): string {
  return execFileSync("docker", ["exec", FIXTURE.container, "cat", path], { encoding: "utf8" });
}

function shellInContainer(command: string): string {
  return execFileSync("docker", ["exec", FIXTURE.container, "sh", "-c", command], { encoding: "utf8" });
}

beforeAll(async () => {
  if (!usePostgres) return;
  dataSource = await startPostgres(FIXTURE);
  await seedAccount(dataSource, { userId: CONTEXT.userId, tenantId: CONTEXT.tenantId, email: "backup@example.test" });
  store = new PostgresArchiveStore(dataSource);
  await store.saveSession(CONTEXT, { ...TEST_SESSION, id: SESSION_ID, title: "The session a restore has to bring back" });

  for (const name of ["backup.sh", "restore.sh"]) {
    execFileSync("docker", ["cp", resolve(process.cwd(), "..", "deploy", name), `${FIXTURE.container}:/tmp/${name}`]);
  }
}, 300_000);

afterAll(async () => { await stopPostgres(dataSource, FIXTURE); });

suite("backing up and restoring the archive", () => {
  it("writes a dump with a checksum beside it", () => {
    // Everything else in this repository can be rebuilt from source; the
    // sessions cannot. Nothing dumped the database until now.
    const output = JSON.parse(script("backup.sh", ["--url", URL_IN_CONTAINER, "--out", BACKUP_DIR, "--label", "first"])) as {
      dump: string;
      bytes: number;
      sha256: string;
    };

    expect(output.bytes, "an empty dump is not a backup").toBeGreaterThan(1000);
    expect(output.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(readInContainer(`${output.dump}.sha256`).trim()).toBe(output.sha256);
  });

  it("brings the archive back after it is gone", async () => {
    // The test that matters: a backup nobody has restored is a promise rather
    // than a copy.
    const dump = JSON.parse(script("backup.sh", ["--url", URL_IN_CONTAINER, "--out", BACKUP_DIR, "--label", "before-loss"])) as { dump: string };
    const before = await store.getSession(CONTEXT, SESSION_ID);
    expect(before, "the fixture session must exist before it is destroyed").not.toBeNull();

    await dataSource!.query("DROP SCHEMA public CASCADE");
    await dataSource!.query("CREATE SCHEMA public");
    // A replacement cluster does not have the global roles from migrations.
    for (const role of ["memoar_row_id_probe", "memoar_app"]) {
      await dataSource!.query(`DROP OWNED BY ${role}`);
      await dataSource!.query(`DROP ROLE ${role}`);
    }
    expect(await countRows(dataSource!, "pg_tables WHERE schemaname = 'public'"), "the archive is gone").toBe(0);

    const restored = JSON.parse(script("restore.sh", ["--url", URL_IN_CONTAINER, "--dump", dump.dump])) as {
      sessions: number;
      turns: number;
    };

    expect(restored.sessions).toBeGreaterThan(0);
    const after = await store.getSession(CONTEXT, SESSION_ID);
    expect(after, "the session came back").not.toBeNull();
    expect(after!.title).toBe("The session a restore has to bring back");
    expect(after!.turns).toHaveLength(before!.turns.length);
    expect(after!.turns[0]!.blocks[0]!.text).toBe(before!.turns[0]!.blocks[0]!.text);
  }, 300_000);

  it("restores the tenant policies, not only the rows", async () => {
    // A restore that brings back the rows without the row-level security
    // policies is worse than no restore: the archive would be readable across
    // tenants and would look completely healthy.
    const policies = await queryRows<{ tablename: string }>(
      dataSource!,
      "SELECT tablename FROM pg_policies WHERE schemaname = 'public'",
    );
    expect(policies.length, "no tenant policies survived the restore").toBeGreaterThan(5);

    const forced = await queryRows<{ relname: string }>(
      dataSource!,
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity`,
    );
    expect(forced.map((row) => row.relname)).toContain("sessions");
    const probes = await queryRows<{ owner: string; callable: boolean; readable: boolean }>(
      dataSource!,
      `SELECT pg_get_userbyid(proowner) AS owner,
              has_function_privilege('memoar_app', oid, 'EXECUTE') AS callable,
              has_column_privilege('memoar_row_id_probe', 'content_blocks', 'text', 'SELECT') AS readable
         FROM pg_proc WHERE proname IN ('memoar_turn_ids_held_elsewhere', 'memoar_block_ids_held_elsewhere')`,
    );
    expect(probes).toHaveLength(2);
    for (const probe of probes) expect(probe).toEqual({ owner: "memoar_row_id_probe", callable: true, readable: false });
  });

  it("refuses to restore over an archive that already has sessions", () => {
    // Restoring an old copy over a working archive is the ordinary way to lose
    // one, so it takes an explicit --replace.
    const dump = JSON.parse(script("backup.sh", ["--url", URL_IN_CONTAINER, "--out", BACKUP_DIR, "--label", "guard"])) as { dump: string };

    expect(() => script("restore.sh", ["--url", URL_IN_CONTAINER, "--dump", dump.dump]))
      .toThrow(/already holds \d+ sessions/u);
    // And goes ahead when told to.
    expect(() => script("restore.sh", ["--url", URL_IN_CONTAINER, "--dump", dump.dump, "--replace"])).not.toThrow();
  }, 300_000);

  it("refuses a dump that does not match its checksum", () => {
    const dump = JSON.parse(script("backup.sh", ["--url", URL_IN_CONTAINER, "--out", BACKUP_DIR, "--label", "damaged"])) as {
      dump: string;
      bytes: number;
    };
    // One byte, in the middle: a truncated file often fails on its own, but a
    // corrupted one can restore happily and silently lose whatever it hit.
    const middle = Math.floor(dump.bytes / 2);
    shellInContainer(`printf '\\xff' | dd of=${dump.dump} bs=1 seek=${middle} conv=notrunc 2>/dev/null`);

    expect(() => script("restore.sh", ["--url", URL_IN_CONTAINER, "--dump", dump.dump, "--replace"]))
      .toThrow(/does not match its checksum/u);
  }, 300_000);

  it("does not publish a dump when pg_dump fails after opening the file", () => {
    const dir = "/tmp/memoar-interrupted";
    shellInContainer(`
      mkdir -p ${dir}/bin
      cat > ${dir}/bin/pg_dump <<'SH'
#!/bin/sh
if [ "$1" = --version ]; then echo 'pg_dump (PostgreSQL) 16.0'; exit 0; fi
for arg in "$@"; do
  case "$arg" in
    --file=*) printf partial > "\${arg#--file=}" && echo 'simulated dump failure' >&2 ;;
  esac
done
exit 1
SH
      chmod +x ${dir}/bin/pg_dump
    `);
    expect(() => execFileSync("docker", [
      "exec", FIXTURE.container, "sh", "-c",
      `PATH=${dir}/bin:$PATH sh /tmp/backup.sh --url '${URL_IN_CONTAINER}' --out ${dir} --label failed`,
    ], { stdio: "pipe" })).toThrow(/simulated dump failure/u);
    expect(shellInContainer(`ls -A ${dir}`).trim()).toBe("bin");
  });

  it("keeps three complete backups even with an interrupted dump in the directory", () => {
    const scheduled = "/tmp/memoar-scheduled";
    // At the paths the compose service mounts them at, because backup-cron.sh
    // runs `sh /backup.sh` and a test that put them somewhere else would prove
    // a layout nothing uses.
    for (const name of ["backup.sh", "backup-cron.sh", "backup-check.sh"]) {
      execFileSync("docker", ["cp", resolve(process.cwd(), "..", "deploy", name), `${FIXTURE.container}:/${name}`]);
    }

    // Stop at the sleep boundary after four complete cycles. A file count
    // can briefly exceed KEEP between the dump and its corresponding prune.
    const log = shellInContainer(`
      mkdir -p ${scheduled}
      MEMOAR_BACKUP_URL='${URL_IN_CONTAINER}'
      MEMOAR_BACKUP_DIR=${scheduled}
      MEMOAR_BACKUP_INTERVAL_SECONDS=1
      MEMOAR_BACKUP_KEEP=3
      cycles=0
      sleep() {
        cycles=$((cycles + 1))
        if [ "$cycles" = 4 ]; then exit 0; fi
        if [ "$cycles" = 3 ]; then
          printf 'interrupted' > ${scheduled}/memoar-partial.dump
        fi
        command sleep "$@"
      }
      . /backup-cron.sh
    `);
    expect(log.match(/"message":"wrote /gu)).toHaveLength(4);
    expect(log.match(/"message":"pruned /gu)).toHaveLength(1);
    const files = shellInContainer(`ls -1 ${scheduled}`).trim().split("\n");
    const checksums = files.filter((file) => file.endsWith(".dump.sha256"));
    expect(checksums).toHaveLength(3);
    for (const checksum of checksums) expect(files).toContain(checksum.slice(0, -7));
    expect(files).toContain("memoar-partial.dump");
    expect(log, "failures have to be loud, or a stopped schedule is invisible").not.toContain('"level":"error"');

    // And the staleness check agrees a recent backup exists.
    expect(() => shellInContainer(`MEMOAR_BACKUP_DIR=${scheduled} sh /backup-check.sh`)).not.toThrow();
  }, 300_000);

  it("reports a schedule that has stopped, which is the failure nobody notices", () => {
    // Losing a backup is visible. A backup that quietly stopped four months ago
    // looks exactly like a healthy one until the day it is needed.
    const stale = "/tmp/memoar-stale";
    shellInContainer(`mkdir -p ${stale} && echo 1 > ${stale}/last-success`);

    expect(() => shellInContainer(`MEMOAR_BACKUP_DIR=${stale} sh /backup-check.sh`))
      .toThrow(/older than/u);

    // And a directory where no backup has ever succeeded is not "fine so far".
    shellInContainer("mkdir -p /tmp/memoar-never");
    expect(() => shellInContainer("MEMOAR_BACKUP_DIR=/tmp/memoar-never sh /backup-check.sh"))
      .toThrow(/no successful backup/u);
  });

  it("moves its alarm when the schedule moves", () => {
    // The window was a flat day and a half, beside a schedule that is a
    // variable. The two only agree while the schedule is daily, and the
    // disagreement is silent in the direction that loses an archive: on an
    // hourly schedule, thirty-five consecutive failures still read as healthy
    // because thirty-five hours is inside a thirty-six hour window.
    const dir = "/tmp/memoar-hourly";
    shellInContainer(`mkdir -p ${dir} && expr $(date -u +%s) - 126000 > ${dir}/last-success`);

    expect(
      () => shellInContainer(`MEMOAR_BACKUP_DIR=${dir} MEMOAR_BACKUP_INTERVAL_SECONDS=3600 sh /backup-check.sh`),
      "thirty-five missed hourly backups reported as healthy",
    ).toThrow(/older than 5400s/u);

    // And the other direction, which is how a working schedule ends up
    // permanently red — a signal that is always red is one people stop reading.
    const weekly = shellInContainer(
      `MEMOAR_BACKUP_DIR=${dir} MEMOAR_BACKUP_INTERVAL_SECONDS=604800 sh /backup-check.sh`,
    );
    expect(JSON.parse(weekly) as { maxAgeSeconds: number }).toMatchObject({ maxAgeSeconds: 907200 });

    // A deployment that knows better still says so for itself.
    expect(() => shellInContainer(
      `MEMOAR_BACKUP_DIR=${dir} MEMOAR_BACKUP_INTERVAL_SECONDS=604800 MEMOAR_BACKUP_MAX_AGE_SECONDS=60 sh /backup-check.sh`,
    )).toThrow(/older than 60s/u);
  });

  it("refuses to dump with a client of the wrong major version", () => {
    // pg_dump writes its own version's settings into the file: an 18 client
    // emits `SET transaction_timeout`, which a 16 server rejects part-way
    // through the restore. The backup looks perfect until the day it is needed,
    // so the mismatch is caught when the dump is taken.
    const fake = "/tmp/wrong-version";
    shellInContainer(
      `mkdir -p ${fake} && printf '#!/bin/sh\\necho "pg_dump (PostgreSQL) 18.6"\\n' > ${fake}/pg_dump && chmod +x ${fake}/pg_dump`,
    );

    expect(() => execFileSync(
      "docker",
      ["exec", "-e", `PATH=${fake}:/usr/local/bin:/usr/bin:/bin`, FIXTURE.container,
        "sh", "/tmp/backup.sh", "--url", URL_IN_CONTAINER, "--out", BACKUP_DIR, "--label", "mismatch"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    )).toThrow(/pg_dump is version 18 but the server is version 16/u);
  }, 300_000);
});
