// Builds the shared account sync engine (agent/crates/memoar-account-sync)
// for the extension: WebAssembly plus its JavaScript bindings in generated/.
//
//   node scripts/build-wasm.mjs
//
// Needs the wasm32-unknown-unknown target and the wasm-bindgen CLI at the
// version the crate pins:
//   rustup target add wasm32-unknown-unknown
//   cargo install wasm-bindgen-cli --version 0.2.132 --locked
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const agent = join(root, "../../agent");
const pinned = readFileSync(join(agent, "crates/memoar-account-sync-wasm/Cargo.toml"), "utf8").match(/wasm-bindgen = "=([\d.]+)"/u)?.[1];

function fail(message) {
  console.error(`build-wasm: ${message}`);
  process.exit(1);
}

let version;
try {
  version = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ").pop();
} catch {
  fail(`wasm-bindgen is not installed. Run: cargo install wasm-bindgen-cli --version ${pinned} --locked`);
}
if (version !== pinned) fail(`wasm-bindgen ${version} is installed, the crate pins ${pinned}. Run: cargo install wasm-bindgen-cli --version ${pinned} --locked`);

// Size over speed for this one artifact. The variables reach only this
// build, whose target directory is its own.
const env = {
  ...process.env,
  CARGO_PROFILE_RELEASE_OPT_LEVEL: "s",
  CARGO_PROFILE_RELEASE_LTO: "true",
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "1",
  CARGO_PROFILE_RELEASE_PANIC: "abort",
};
execFileSync("cargo", ["build", "-p", "memoar-account-sync-wasm", "--target", "wasm32-unknown-unknown", "--release", "--locked", "--manifest-path", join(agent, "Cargo.toml")], { stdio: "inherit", env });
const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps", "--manifest-path", join(agent, "Cargo.toml")], { encoding: "utf8" }));
const wasm = join(metadata.target_directory, "wasm32-unknown-unknown/release/memoar_account_sync_wasm.wasm");
const out = join(root, "generated");
mkdirSync(out, { recursive: true });
execFileSync("wasm-bindgen", ["--target", "web", "--out-dir", out, wasm], { stdio: "inherit" });
console.log(`built ${out}`);
