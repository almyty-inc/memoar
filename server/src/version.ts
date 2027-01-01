import { readFileSync } from "node:fs";

/*
  The product version is the one in server/package.json, which scripts/release/
  check-versions.mjs --all keeps equal to the CLI, desktop and web versions.
  From src/ the manifest is one level up, from the built dist/src/ it is two
  (the image copies server/package.json to /app/package.json), so both are
  tried and the server's own manifest wins.
*/
function readVersion(): string {
  for (const relative of ["../package.json", "../../package.json"]) {
    try {
      const manifest = JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (manifest.name === "@memoar/server" && manifest.version) return manifest.version;
    } catch {
      // Not there in this layout. Try the next one.
    }
  }
  return "unknown";
}

export const PRODUCT_VERSION = readVersion();
