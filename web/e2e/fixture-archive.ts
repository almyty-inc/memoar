import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

/*
  The live Compose stack's account, the fixture archive every browser test
  reads, and signing in. Shared by the specs in this folder.
*/

// The local stack's bootstrap account (deploy/docker-compose.dev.yml); override with MEMOAR_E2E_*.
export const email = process.env.MEMOAR_E2E_EMAIL ?? 'owner@memoar.local';
export const password = process.env.MEMOAR_E2E_PASSWORD ?? 'local-stack-password-change-me';
export const apiBase = process.env.MEMOAR_E2E_API_URL ?? 'http://127.0.0.1:4000/v1';
// The archive names a session after its first prompt when the source gives no title.
export const fixtureTitle = process.env.MEMOAR_E2E_FIXTURE_TITLE ?? 'Find the cause of the failing archive test.';
const fixturePath = fileURLToPath(new URL('../../contracts/fixtures/claude-code/v1/session-1/input/session.jsonl', import.meta.url));
const fixtureCount = 35;

interface SessionList {
  items: Array<{ id: string; source: string; title: string }>;
}

function fixtureVariant(raw: string, index: number): Buffer {
  const base = 0x1000 + index * 0x10;
  const uuid = (offset: number) => `0191cafe-0000-7000-8000-${(base + offset).toString(16).padStart(12, '0')}`;
  const replacements = [
    ['0191cafe-0000-7000-8000-00000000000b', uuid(0)],
    ['0191cafe-0000-7000-8000-00000000000c', uuid(1)],
    ['0191cafe-0000-7000-8000-00000000000d', uuid(2)],
    ['0191cafe-0000-7000-8000-00000000000e', uuid(3)],
    ['0191cafe-0000-7000-8000-00000000000f', uuid(4)],
    ['0191cafe-0000-7000-8000-000000000010', uuid(5)],
  ] as const;
  let variant = raw;
  for (const [original, replacement] of replacements) variant = variant.replaceAll(original, replacement);
  const records = variant.trim().split('\n').map((line) => JSON.parse(line) as {
    message: { content: string | Array<Record<string, unknown>> };
  });
  const assistant = records[1];
  if (assistant && Array.isArray(assistant.message.content)) {
    assistant.message.content.push(
      {
        id: uuid(6),
        kind: 'tool_result',
        callId: 'fixture-call-1',
        text: '{\"status\":\"preserved\",\"parentId\":\"native-parent\"}',
        data: { status: 'success' },
      },
      {
        id: uuid(7),
        kind: 'diff',
        data: {
          path: 'src/archive.ts',
          oldText: 'parentId: null',
          newText: 'parentId: nativeParentId',
        },
      },
    );
  }
  return Buffer.from(records.map((record) => JSON.stringify(record)).join('\n'));
}

export async function ensureFixtureArchive(request: APIRequestContext): Promise<void> {
  const loginResponse = await request.post(`${apiBase}/auth/login`, { data: { email, password } });
  expect(loginResponse.status(), 'Compose fixture login must use the documented non-production seed').toBe(200);
  const login = await loginResponse.json() as { accessToken: string };
  const browserHeaders = { Authorization: `Bearer ${login.accessToken}` };

  const currentResponse = await request.get(`${apiBase}/sessions?limit=100`, { headers: browserHeaders });
  expect(currentResponse.ok()).toBeTruthy();
  const current = await currentResponse.json() as SessionList;
  if (current.items.filter((session) => session.source === 'claude-code').length >= fixtureCount) return;

  const machineResponse = await request.post(`${apiBase}/machines`, {
    headers: browserHeaders,
    data: { name: 'Playwright fixture importer', platform: 'linux', agentVersion: 'e2e' },
  });
  expect(machineResponse.ok()).toBeTruthy();
  const machine = await machineResponse.json() as { id: string };
  const tokenResponse = await request.post(`${apiBase}/auth/machine-token`, {
    headers: browserHeaders,
    data: { machineId: machine.id },
  });
  expect(tokenResponse.ok()).toBeTruthy();
  const machineSession = await tokenResponse.json() as { token: string };
  const machineHeaders = { Authorization: `Bearer ${machineSession.token}` };

  const raw = await readFile(fixturePath, 'utf8');
  const artifacts = Array.from({ length: fixtureCount }, (_, index) => {
    const bytes = fixtureVariant(raw, index);
    return {
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sourcePath: `e2e/claude-code-${index}.jsonl`,
    };
  });
  const deltaResponse = await request.post(`${apiBase}/ingest/delta`, {
    headers: machineHeaders,
    data: { machineId: machine.id, hashes: artifacts.map((artifact) => artifact.sha256) },
  });
  expect(deltaResponse.ok()).toBeTruthy();
  const delta = await deltaResponse.json() as { missing: string[] };
  const missing = new Set(delta.missing);
  await Promise.all(artifacts.filter((artifact) => missing.has(artifact.sha256)).map(async (artifact) => {
    const response = await request.put(`${apiBase}/ingest/artifacts/${artifact.sha256}`, {
      headers: {
        ...machineHeaders,
        'content-type': 'application/octet-stream',
        'x-memoar-source': 'claude-code@v1',
        'x-memoar-source-path': artifact.sourcePath,
      },
      data: artifact.bytes,
    });
    const responseBody = (await response.text()).slice(0, 512);
    expect(
      response.ok(),
      `artifact PUT ${artifact.sha256} returned HTTP ${response.status()}: ${responseBody}`,
    ).toBeTruthy();
  }));
  const manifestResponse = await request.post(`${apiBase}/ingest/manifests`, {
    headers: machineHeaders,
    data: {
      machineId: machine.id,
      batchId: `playwright-${Date.now()}`,
      artifacts: artifacts.map((artifact) => ({
        sha256: artifact.sha256,
        size: artifact.bytes.byteLength,
        source: 'claude-code@v1',
        sourcePath: artifact.sourcePath,
        modifiedAt: '2026-08-18T00:00:00.000Z',
      })),
    },
  });
  expect(manifestResponse.status()).toBe(202);

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const sessionsResponse = await request.get(`${apiBase}/sessions?limit=100`, { headers: browserHeaders });
    const sessions = await sessionsResponse.json() as SessionList;
    if (sessions.items.filter((session) => session.source === 'claude-code').length >= fixtureCount) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Fixture ingest did not materialize ${fixtureCount} Claude Code sessions`);
}

export async function signIn(page: Page): Promise<void> {
  await page.goto('/#/timeline');
  const signIn = page.getByRole('heading', { name: 'Sign in' });
  if (await signIn.isVisible()) {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /^Sign in/ }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
  await expect(page.getByText('Demo archive', { exact: true })).toHaveCount(0);
}

