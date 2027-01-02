#!/usr/bin/env node
// Resolves the version a release run builds and refuses the run when the
// places that carry that version disagree.
//
//   node scripts/release/check-versions.mjs [--version X.Y.Z | --tag vX.Y.Z] [--binaries] [--npm] [--all]
//
// --binaries  the agent is being built. agent/Cargo.toml, the memoar-cli entry
//             in agent/Cargo.lock and the launcher's AGENT_VERSION must all
//             equal the version, because the launcher downloads exactly that
//             release tag.
// --npm       the launcher is being published. packages/npx/package.json must
//             equal the version.
// --all       every place that carries the product version must agree: Cargo,
//             the desktop app, the launcher, the browser extension, the root, server and web packages.
//             ci-local runs this on every push.
//
// With neither flag only the version format is checked. The resolved version is
// printed on stdout and, under GitHub Actions, written to $GITHUB_OUTPUT.

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(resolve(root, file), 'utf8');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? (args[index + 1] ?? '') : '';
};

export function cargoVersion(manifest) {
  const section = manifest.split(/^\[/m).find((part) => part.startsWith('workspace.package]'));
  return section?.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

export function lockVersion(lock, name) {
  for (const entry of lock.split('[[package]]')) {
    if (new RegExp(`^\\s*name\\s*=\\s*"${name}"\\s*$`, 'm').test(entry)) {
      return entry.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
    }
  }
  return null;
}

export function agentVersion(platformSource) {
  return platformSource.match(/const AGENT_VERSION = "([^"]+)"/)?.[1] ?? null;
}

const cargo = cargoVersion(read('agent/Cargo.toml'));
const tag = option('--tag').replace(/^refs\/tags\//, '').replace(/^v/, '');
const version = option('--version') || tag || cargo;
const failures = [];

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  failures.push(`"${version}" is not a semantic version`);
}

if (flag('--binaries')) {
  const markers = {
    'agent/Cargo.toml [workspace.package] version': cargo,
    'agent/Cargo.lock memoar-cli': lockVersion(read('agent/Cargo.lock'), 'memoar-cli'),
    'packages/npx/lib/platform.js AGENT_VERSION': agentVersion(read('packages/npx/lib/platform.js')),
  };
  for (const [where, value] of Object.entries(markers)) {
    if (value !== version) failures.push(`${where} is ${value ?? '(unreadable)'} but the release is ${version}`);
  }
}

if (flag('--npm')) {
  const launcher = JSON.parse(read('packages/npx/package.json')).version;
  if (launcher !== version) {
    failures.push(`packages/npx/package.json is ${launcher} but the npm publish is ${version}`);
  }
}

// One product version. The CLI, the desktop app, the launcher, the server and
// the web app all carry the same X.Y.Z, so a version names one state of the
// whole product and /health reports the version that is actually deployed.
// The contract keeps its own version in contracts/VERSION.
if (flag('--all')) {
  const json = (file) => JSON.parse(read(file)).version;
  const markers = {
    'agent/Cargo.toml [workspace.package] version': cargo,
    'agent/Cargo.lock memoar-cli': lockVersion(read('agent/Cargo.lock'), 'memoar-cli'),
    'agent/crates/memoar-desktop/Cargo.toml': read('agent/crates/memoar-desktop/Cargo.toml').match(/^version\s*=\s*"([^"]+)"/m)?.[1],
    'agent/crates/memoar-desktop/Cargo.lock memoar-desktop': lockVersion(read('agent/crates/memoar-desktop/Cargo.lock'), 'memoar-desktop'),
    'agent/crates/memoar-desktop/nsh.json': json('agent/crates/memoar-desktop/nsh.json'),
    'packages/npx/lib/platform.js AGENT_VERSION': agentVersion(read('packages/npx/lib/platform.js')),
    'packages/npx/package.json': json('packages/npx/package.json'),
    'packages/extension/package.json': json('packages/extension/package.json'),
    'package.json': json('package.json'),
    'server/package.json': json('server/package.json'),
    'web/package.json': json('web/package.json'),
  };
  for (const [where, value] of Object.entries(markers)) {
    if (value !== version) failures.push(`${where} is ${value ?? '(unreadable)'} but the product version is ${version}`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`version check failed: ${failure}`);
  process.exit(1);
}

console.log(version);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
}
