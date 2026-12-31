import type { TenantContext } from "./context.js";
import type { TenantRunner } from "./postgres/runner.js";

export interface PrivateFile {
  id: string;
  name: string;
  size: number;
  kind: "attachment" | "output";
  createdAt: Date;
}

export type StoredFile = PrivateFile & { body: Buffer };
export interface PrivateFiles {
  list(context: TenantContext, session: string): Promise<PrivateFile[]>;
  put(context: TenantContext, session: string, file: StoredFile): Promise<PrivateFile>;
  get(context: TenantContext, session: string, id: string): Promise<StoredFile | undefined>;
  remove(context: TenantContext, session: string, id: string): Promise<void>;
}

function meta({ id, name, size, kind, createdAt }: PrivateFile): PrivateFile {
  return { id, name, size, kind, createdAt };
}

export class MemoryPrivateFiles implements PrivateFiles {
  private readonly rows = new Map<string, Map<string, StoredFile>>();

  private bucket(context: TenantContext, session: string) {
    return [context.tenantId, session, context.userId].join(":");
  }

  list(context: TenantContext, session: string) {
    const files = this.rows.get(this.bucket(context, session));
    return Promise.resolve(files ? [...files.values()].reverse().map(meta) : []);
  }

  put(context: TenantContext, session: string, file: StoredFile) {
    const key = this.bucket(context, session);
    const files = this.rows.get(key) ?? new Map<string, StoredFile>();
    const existing = files.get(file.id);
    if (existing) return Promise.resolve(meta(existing));
    files.set(file.id, file);
    this.rows.set(key, files);
    return Promise.resolve(meta(file));
  }

  get(context: TenantContext, session: string, id: string) {
    return Promise.resolve(this.rows.get(this.bucket(context, session))?.get(id));
  }

  remove(context: TenantContext, session: string, id: string) {
    this.rows.get(this.bucket(context, session))?.delete(id);
    return Promise.resolve();
  }

  forgetSession(compound: string) {
    for (const key of this.rows.keys()) if (key.startsWith(compound + ":")) this.rows.delete(key);
  }
}

const COLUMNS = 'id, name, size, kind, "createdAt"';
const OWNER = '"tenantId" = $1 AND "sessionId" = $2 AND "ownerId" = $3';

export class PostgresPrivateFiles implements PrivateFiles {
  constructor(private readonly runner: TenantRunner) {}

  list(context: TenantContext, session: string) {
    return this.runner.inTenant<PrivateFile[]>(context, (manager) => manager.query(
      `SELECT ${COLUMNS} FROM private_session_files WHERE ${OWNER} ORDER BY "createdAt" DESC, id`,
      [context.tenantId, session, context.userId],
    ));
  }

  put(context: TenantContext, session: string, file: StoredFile) {
    return this.runner.inTenant(context, async (manager) => {
      const keys = [context.tenantId, session, context.userId, file.id];
      const added: PrivateFile[] = await manager.query(
        `INSERT INTO private_session_files ("tenantId", "sessionId", "ownerId", id, name, size, kind, body)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
        [...keys, file.name, file.size, file.kind, file.body],
      );
      if (added[0]) return added[0];
      const rows: PrivateFile[] = await manager.query(
        `SELECT ${COLUMNS} FROM private_session_files WHERE ${OWNER} AND id = $4`, keys,
      );
      if (!rows[0]) throw new Error("File removed during upload");
      return rows[0];
    });
  }

  async get(context: TenantContext, session: string, id: string) {
    const rows = await this.runner.inTenant<StoredFile[]>(context, (manager) => manager.query(
      `SELECT ${COLUMNS}, body FROM private_session_files WHERE ${OWNER} AND id = $4`,
      [context.tenantId, session, context.userId, id],
    ));
    return rows[0];
  }

  async remove(context: TenantContext, session: string, id: string) {
    await this.runner.inTenant(context, (manager) => manager.query(
      `DELETE FROM private_session_files WHERE ${OWNER} AND id = $4`,
      [context.tenantId, session, context.userId, id],
    ));
  }
}
