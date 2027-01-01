// Builds the two loadable packages from one source tree:
//
//   dist/chromium  Chrome, Edge, Brave, Opera, Vivaldi, Arc (module service worker)
//   dist/firefox   Firefox (event page of classic scripts)
//
//   node scripts/build.mjs [--zip]
//
// The manifest comes from src/manifest.ts, loaded with Node's type stripping.
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { manifest } = await import(join(root, "src/manifest.ts"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const zip = process.argv.includes("--zip");

// The shared engine first: generated/ holds its WebAssembly and bindings.
execFileSync("node", [join(root, "scripts/build-wasm.mjs")], { stdio: "inherit" });

const targets = {
  chromium: { target: "chrome120", backgroundFormat: "esm" },
  firefox: { target: "firefox128", backgroundFormat: "iife" },
};

for (const [name, options] of Object.entries(targets)) {
  const out = join(root, "dist", name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const shared = { bundle: true, target: options.target, legalComments: "none", logLevel: "warning" };
  // The engine's bindings fall back to `import.meta.url` only when no URL is
  // given. The background always gives one, so Firefox's classic script
  // can go without it.
  await build({ ...shared, entryPoints: [join(root, "src/background.ts")], outfile: join(out, "background.js"), format: options.backgroundFormat, logOverride: { "empty-import-meta": "silent" } });
  await build({ ...shared, entryPoints: [join(root, "src/ui/popup.ts")], outfile: join(out, "popup.js"), format: "esm" });
  cpSync(join(root, "static"), out, { recursive: true });
  cpSync(join(root, "generated/memoar_account_sync_wasm_bg.wasm"), join(out, "core.wasm"));
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest(name, version), null, 2)}\n`);
  if (zip) {
    const archive = join(root, "dist", `memoar-${name}-${version}.zip`);
    rmSync(archive, { force: true });
    execFileSync("zip", ["-qr", archive, "."], { cwd: out });
  }
  console.log(`built ${out}`);
}
