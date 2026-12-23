import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// The local stack's bootstrap account (deploy/docker-compose.dev.yml); override with MEMOAR_E2E_*.
const email = process.env.MEMOAR_E2E_EMAIL ?? 'owner@memoar.local';
const password = process.env.MEMOAR_E2E_PASSWORD ?? 'local-stack-password-change-me';
const apiBase = process.env.MEMOAR_E2E_API_URL ?? 'http://127.0.0.1:4000/v1';
// The archive names a session after its first prompt when the source gives no title.
const fixtureTitle = process.env.MEMOAR_E2E_FIXTURE_TITLE ?? 'Find the cause of the failing archive test.';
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

async function ensureFixtureArchive(request: APIRequestContext): Promise<void> {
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

async function signIn(page: Page): Promise<void> {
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

/** Enter on a query in the sidebar's search box opens the Search page with it. */
async function searchAll(page: Page, query: string): Promise<void> {
  const box = page.getByRole('combobox', { name: 'Search or jump to' });
  await box.fill(query);
  await box.press('Enter');
  await expect(page.getByRole('searchbox', { name: 'Search sessions' })).toHaveValue(query);
}

async function openFixture(page: Page): Promise<void> {
  await searchAll(page, 'parent reference');
  const result = page.locator('.result-row').first();
  await expect(result).toBeVisible();
  await result.click();
  await expect(page.getByRole('group', { name: 'Session actions' })).toBeVisible();
}

/**
 * Presses Share wherever the header put it. A header narrower than 640 pixels
 * moves Share into More (visibleActions), which is where it sits beside the
 * session list at the gate's 1280 pixel viewport.
 */
async function pressShare(page: Page): Promise<void> {
  const actions = page.getByRole('group', { name: 'Session actions' });
  const button = actions.getByRole('button', { name: 'Share', exact: true });
  if (await button.isVisible()) {
    await button.click();
    return;
  }
  await actions.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
}

// Deliberately NOT serial. The config already pins workers to 1 so these run
// in order against one live stack, but serial mode also SKIPS every remaining
// test after the first failure — which meant a red run reported one defect and
// hid the rest, costing a full CI cycle per bug. Each test signs in and creates
// its own data, so they stand alone.
test.describe.configure({ mode: 'default' });

test.describe('Memoar live Compose browser acceptance', () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    await ensureFixtureArchive(request);
  });
  test('authenticates, offers only the providers this deployment has, and never falls back to demo data', async ({ page }) => {
    await page.goto('/#/signin');
    // The compose stack configures no OAuth, so neither button belongs here. A
    // provider button on a server with no credentials for it answers 401 when
    // somebody presses it, and on this page it would be the only way in.
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    const loginResponse = page.waitForResponse((response) => response.url().endsWith('/v1/auth/login') && response.request().method() === 'POST');
    await page.getByRole('button', { name: /^Sign in/ }).click();
    await expect((await loginResponse).status()).toBe(200);
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    await expect(page.getByText('Demo archive', { exact: true })).toHaveCount(0);
  });

  test('lets somebody who has no account create one', async ({ page }) => {
    // Until recently this was impossible: the only sign-up affordances were the
    // two provider buttons, which fail on a deployment without OAuth, and no
    // email registration existed at all.
    await page.goto('/#/signin');
    await page.getByRole('button', { name: 'Create an archive' }).click();
    await expect(page.getByRole('heading', { name: 'Create an archive' })).toBeVisible();

    const address = `e2e-${Date.now()}@memoar.test`;
    await page.getByLabel('Email').fill(address);
    await page.getByLabel('Password').fill('a-password-of-real-length');
    const registered = page.waitForResponse((response) => response.url().endsWith('/v1/auth/register') && response.request().method() === 'POST');
    await page.getByRole('button', { name: /^Create archive/ }).click();
    expect((await registered).status()).toBe(201);

    // Signed straight in, and into an archive of their own rather than the one
    // the fixture account owns.
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    // The address lives in the account menu, once.
    await page.getByRole('button', { name: 'Account' }).click();
    await expect(page.getByRole('menu', { name: 'Account' })).toContainText(address);
  });

  test('covers onboarding, fixture visibility, filters, and a second timeline page', async ({ page }) => {
    await signIn(page);
    // This step used to assert the mock-up: a "Connect source" button, an
    // `npx memoar connect` command the CLI does not have, and an "I ran the
    // command" button that only set a flag. It now checks that the page hands
    // over commands the agent accepts and lists the machines that exist.
    await page.getByRole('link', { name: 'Machines', exact: true }).click();
    await page.getByRole('button', { name: 'Connect a machine' }).click();
    await expect(page.getByRole('heading', { name: 'Get started' })).toBeVisible();
    // A self-hosted archive (this stack) is named; the hosted one is not.
    await expect(page.locator('.install-command').first()).toContainText('npx memoar login --endpoint');
    await expect(page.getByText('npx memoar service install')).toBeVisible();
    await expect(page.getByRole('link', { name: /macOS/ })).toBeVisible();
    // The fixture importer registered a machine and its sessions, so the
    // checklist is done and the archive is reachable from here.
    await page.getByRole('button', { name: 'Open your sessions' }).click();
    await expect(page.getByText(fixtureTitle, { exact: true }).first()).toBeVisible();

    // A filter is answered by the archive, not by the rows already loaded, so
    // it reaches sessions older than the first timeline page.
    const source = page.getByRole('group', { name: 'Filter by agent' });
    const filtered = page.waitForResponse((response) =>
      response.url().includes('/v1/sessions?') && response.url().includes('agent=claude-code'));
    await source.getByRole('button', { name: 'Claude Code' }).click();
    expect((await filtered).ok()).toBeTruthy();
    await expect(page.getByText(fixtureTitle, { exact: true }).first()).toBeVisible();

    await source.getByRole('button', { name: 'All', exact: true }).click();
    const loadMore = page.getByRole('button', { name: 'Load older sessions' });
    await expect(loadMore).toBeVisible();
    const secondPage = page.waitForResponse((response) =>
      response.url().includes('/v1/sessions/timeline?') && response.url().includes('cursor='));
    await loadMore.click();
    expect((await secondPage).ok()).toBeTruthy();
    await expect(loadMore).toHaveCount(0);
  });

  test('renders live search highlighting, aggregations, and realized retrieval mode', async ({ page }) => {
    await signIn(page);
    const responsePromise = page.waitForResponse((response) => response.url().includes('/v1/search?') && response.request().method() === 'GET');
    await searchAll(page, 'parent reference');
    const response = await responsePromise;
    expect(response.ok()).toBeTruthy();
    await expect(page.locator('.result-row').first()).toBeVisible();
    await expect(page.locator('.result-row mark').first()).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Search filters' })).toContainText('Claude Code');
    await expect(page.locator('.results-meta')).toContainText(/lexical|hybrid/);
  });

  test('renders live thinking, collapsible tool data, syntax tokens, diffs, tokens, and provenance', async ({ page }) => {
    await signIn(page);
    await openFixture(page);
    await expect(page.locator('.thinking-hidden').first()).toBeVisible();
    await page.getByLabel('Show thinking').check();
    await expect(page.locator('.thinking-block').first()).toBeVisible();
    // Tool calls render by kind: a shell command as a terminal, an edit as a
    // diff, anything else as one line that opens onto its highlighted input.
    const tool = page.locator('details.tool-block, .terminal-block').first();
    await expect(tool).toBeVisible();
    const generic = page.locator('details.tool-block').first();
    if (await generic.count()) {
      await generic.locator('summary').click();
      await expect(generic.locator('.code-block').first()).toBeVisible();
    }
    await expect(page.getByRole('table', { name: /Diff for/ })).toBeVisible();
    // Token figures moved out of Details into the stats strip at the top.
    await expect(page.getByRole('region', { name: 'Session figures' })).toContainText('Tokens');
    const details = page.locator('details.session-details');
    if (!(await details.getAttribute('open'))) await details.locator('summary').click();
    await expect(page.locator('.provenance-item').first()).toBeVisible();
  });

  test('creates a collection against the API', async ({ page }) => {
    await signIn(page);
    await page.getByRole('link', { name: 'Collections', exact: true }).click();
    await page.getByRole('button', { name: 'New collection' }).click();
    const name = `E2E evidence ${Date.now()}`;
    await page.getByLabel('Name').fill(name);
    await page.getByLabel('Description').fill('Created by the live Compose browser gate');
    const responsePromise = page.waitForResponse((response) => response.url().endsWith('/v1/collections') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Create collection' }).click();
    const createdResponse = await responsePromise;
    expect(createdResponse.ok()).toBeTruthy();
    const created = await createdResponse.json() as { id: string; name: string };
    expect(created.name).toBe(name);

    // A new collection opens as its own page, at the id the archive assigned.
    await expect(page).toHaveURL(new RegExp(`/collections/${created.id}$`));
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page.getByText('Created by the live Compose browser gate')).toBeVisible();
    await expect(page.getByText('No sessions in this collection yet.')).toBeVisible();

    // And it is listed when the collections are read back.
    await page.getByRole('link', { name: '‹ Collections' }).click();
    await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveAttribute('href', `/collections/${created.id}`);
  });

  test('requires review before sharing and exposes copy management', async ({ page, request }) => {
    await signIn(page);
    await openFixture(page);

    // The dialog reads what the secret scan found before it offers anything.
    // The fixture has no findings, so the review is recorded on its own and
    // the dialog moves on. It must not offer an audience before that review.
    const findingsRead = page.waitForResponse((response) =>
      response.url().includes('/v1/annotations?sessionId=') && response.request().method() === 'GET');
    const firstReview = page.waitForResponse((response) =>
      /\/v1\/sessions\/[^/]+\/redaction-reviews$/.test(response.url()) && response.request().method() === 'POST');
    await pressShare(page);
    expect((await findingsRead).ok()).toBeTruthy();
    expect((await firstReview).ok()).toBeTruthy();
    const dialog = page.getByRole('dialog', { name: 'Share this session' });
    await expect(dialog).toContainText('No findings recorded. Check for private details before sharing.');
    const audience = dialog.getByRole('radiogroup', { name: 'Who can see it' });
    await expect(audience.getByRole('radio', { name: /Anyone with the link/ })).toBeChecked();
    await expect(audience.getByRole('radio', { name: /Only people I invite/ })).toBeVisible();

    // Publishing records a fresh review and hands its id to the publish call,
    // so a public page can only exist against a review. Press the button and
    // require the round trip: a visible button once shipped with no handler.
    await expect(dialog.getByText('This is what anyone with the link will see')).toBeVisible();
    const publishReview = page.waitForResponse((response) =>
      /\/v1\/sessions\/[^/]+\/redaction-reviews$/.test(response.url()) && response.request().method() === 'POST');
    const published = page.waitForResponse((response) =>
      response.url().endsWith('/v1/sharing/public') && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Publish page' }).click();
    const review = await (await publishReview).json() as { id: string };
    const publishResponse = await published;
    expect(publishResponse.status(), `publish POST returned ${publishResponse.status()}`).toBe(201);
    expect((publishResponse.request().postDataJSON() as { redactionReviewId?: string }).redactionReviewId).toBe(review.id);
    const share = await publishResponse.json() as { id: string; slug: string; status: string };
    expect(share.status).toBe('active');
    await expect(dialog.locator('.command code')).toContainText(`/s/${share.slug}`);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toHaveCount(0);

    // The page is listed under Shared, and unpublishing changes it on the
    // server rather than dropping a row locally.
    await page.getByRole('link', { name: 'Shared', exact: true }).click();
    const pages = page.getByRole('tabpanel', { name: 'Public pages' });
    const live = pages.locator('.share-row').filter({ has: page.getByRole('button', { name: 'Unpublish' }) });
    await expect(live.first()).toBeVisible();
    const before = await live.count();
    const unpublished = page.waitForResponse((response) =>
      response.url().includes('/v1/sharing/public/') && response.request().method() === 'DELETE');
    await live.first().getByRole('button', { name: 'Unpublish' }).click();
    expect((await unpublished).ok()).toBeTruthy();
    await expect(live).toHaveCount(before - 1);

    // A copy for another memoar account replaced transfers. It goes through
    // the same review, then shows under Copies, and the recipient sees it.
    const recipientEmail = `copy-${Date.now()}@memoar.test`;
    const recipientPassword = 'a-password-of-real-length';
    const registered = await request.post(`${apiBase}/auth/register`, { data: { email: recipientEmail, password: recipientPassword } });
    expect(registered.status()).toBe(201);

    await page.getByRole('button', { name: 'Send a copy' }).click();
    const send = page.getByRole('dialog', { name: 'Send a copy to another memoar account' });
    await expect(send).toBeVisible();
    await send.getByLabel('Their memoar email').fill(recipientEmail);
    const copyReview = page.waitForResponse((response) =>
      /\/v1\/sessions\/[^/]+\/redaction-reviews$/.test(response.url()) && response.request().method() === 'POST');
    const offered = page.waitForResponse((response) =>
      response.url().endsWith('/v1/sharing/transfers') && response.request().method() === 'POST');
    await send.getByRole('button', { name: 'Send copy' }).click();
    const copyReviewBody = await (await copyReview).json() as { id: string };
    const offer = await offered;
    expect(offer.status(), `copy POST returned ${offer.status()}`).toBe(201);
    expect((offer.request().postDataJSON() as { redactionReviewId?: string }).redactionReviewId).toBe(copyReviewBody.id);
    const transfer = await offer.json() as { id: string };

    await expect(page.getByRole('tab', { name: /Copies/ })).toHaveAttribute('aria-selected', 'true');
    const copies = page.getByRole('tabpanel', { name: 'Copies' });
    const sent = copies.locator('.transfer-row').filter({ hasText: recipientEmail });
    await expect(sent).toContainText('To');
    await expect(sent).toContainText('Waiting for them');

    const recipientLogin = await request.post(`${apiBase}/auth/login`, { data: { email: recipientEmail, password: recipientPassword } });
    expect(recipientLogin.status()).toBe(200);
    const { accessToken } = await recipientLogin.json() as { accessToken: string };
    const incoming = await request.get(`${apiBase}/sharing/transfers`, { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(incoming.ok()).toBeTruthy();
    const { items } = await incoming.json() as { items: Array<{ id: string; status: string }> };
    expect(items.find((item) => item.id === transfer.id)?.status).toBe('pending');
  });

  test('jumps to a session from the search box and moves with j and k', async ({ page }) => {
    await signIn(page);
    await page.keyboard.press('ControlOrMeta+k');
    const box = page.getByRole('combobox', { name: 'Search or jump to' });
    await expect(box).toBeFocused();
    await box.fill(fixtureTitle.slice(0, 12));
    const results = page.getByRole('listbox', { name: 'Results' });
    await expect(results.getByRole('option').first()).toContainText('Search all sessions for');
    // The first row opens the Search page. The next is the session itself.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(box).toHaveAttribute('aria-expanded', 'false');
    await expect(page).toHaveURL(/\/sessions\//);

    // The list and the transcript are both live: j moves the selection and
    // the transcript beside it follows without a page load.
    const before = page.url();
    await page.locator('body').focus();
    await page.keyboard.press('j');
    await expect.poll(() => page.url()).not.toBe(before);
    await expect(page.getByRole('group', { name: 'Session actions' })).toBeVisible();
  });

  test('builds a cited pack preview and queues a live conversion', async ({ page }) => {
    await signIn(page);
    await openFixture(page);
    const packResponse = page.waitForResponse((response) => response.url().endsWith('/v1/pack') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Preview context pack' }).click();
    expect((await packResponse).ok()).toBeTruthy();
    const packDialog = page.getByRole('dialog', { name: 'Context pack' });
    await expect(packDialog).toContainText(/excerpt/);
    await expect(packDialog).toContainText(/turns \d+ to \d+/);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await page.getByRole('button', { name: 'Continue in…', exact: true }).click();
    await page.getByRole('radio', { name: /Codex/ }).click();
    const destination = await page.getByRole('combobox', { name: 'Open on' }).inputValue();
    await page.getByLabel(/Project folder on/u).fill('/workspace/demo');
    const deliveryResponse = page.waitForResponse((response) => response.url().endsWith('/materialize') && response.request().method() === 'POST');
    const conversionResponse = page.waitForResponse((response) => response.url().endsWith('/v1/convert') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Start native conversion', exact: true }).click();
    expect((await conversionResponse).status()).toBe(202);
    const delivery = await deliveryResponse;
    expect(delivery.status()).toBe(202);
    expect(delivery.request().postDataJSON()).toEqual({ machineId: destination });
    await expect(page.getByRole('dialog', { name: 'Continue in another agent' })).toContainText('Queued for ');
  });

  test('shows registered machines, source state, API keys, and the live MCP endpoint', async ({ page }) => {
    await signIn(page);
    await page.getByRole('link', { name: 'Machines', exact: true }).click();
    await expect(page.locator('.machine').first()).toBeVisible();
    await expect(page.locator('.source-row').first()).toBeVisible();

    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'API keys and MCP' }).click();
    await expect(page.getByRole('heading', { name: 'Remote MCP' })).toBeVisible();
    await expect(page.locator('.mcp-section .command code').first()).toContainText('/mcp');
    await page.getByRole('button', { name: 'Create key' }).click();
    const keyName = `Playwright ${Date.now()}`;
    await page.getByLabel('Key name').fill(keyName);
    const responsePromise = page.waitForResponse((response) => response.url().endsWith('/v1/auth/api-keys') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Create key', exact: true }).last().click();
    expect((await responsePromise).status()).toBe(201);
    await expect(page.getByRole('dialog', { name: 'Copy your new key' })).toContainText('memoar_');
  });

  test('imports a consumer ZIP through machine-token delta, raw upload, manifest, and worker visibility', async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByLabel('Format').selectOption('chatgpt-export');
    await page.getByLabel('Archive file').setInputFiles('../contracts/fixtures/chatgpt-export/2026-08/session-1/input/export.zip');
    const machineToken = page.waitForResponse((response) => response.url().endsWith('/v1/auth/machine-token') && response.request().method() === 'POST');
    const delta = page.waitForResponse((response) => response.url().endsWith('/v1/ingest/delta') && response.request().method() === 'POST');
    const artifact = page.waitForResponse((response) => response.url().includes('/v1/ingest/artifacts/') && response.request().method() === 'PUT');
    const manifest = page.waitForResponse((response) => response.url().endsWith('/v1/ingest/manifests') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Import archive' }).click();
    expect((await machineToken).ok()).toBeTruthy();
    expect((await delta).ok()).toBeTruthy();
    const artifactResponse = await artifact;
    const artifactBody = (await artifactResponse.text()).slice(0, 512);
    expect(
      artifactResponse.ok(),
      `archive artifact PUT returned HTTP ${artifactResponse.status()}: ${artifactBody}`,
    ).toBeTruthy();
    expect((await manifest).status()).toBe(202);
    await expect(page.getByRole('status', { name: 'Import progress' })).toContainText('ready', { timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Open session' })).toBeVisible();
  });
});
