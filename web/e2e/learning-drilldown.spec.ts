import { expect, test } from '@playwright/test';
import { apiBase, email, ensureFixtureArchive, fixtureTitle, password, signIn } from './fixture-archive';

/*
  Learnings stay traceable: one click from a fact on the Memory page to the
  turns it came from, highlighted in the session view, and the address that
  click lands on opens the same turns again. Runs against the live Compose
  stack like compose.spec.ts and writes only a synthetic fact it deletes.
*/

test.describe('Learning drill-down', () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    await ensureFixtureArchive(request);
  });

  test('opens a fact at its source turns, highlighted, and keeps them in the address', async ({ page, request }) => {
    const login = await (await request.post(`${apiBase}/auth/login`, { data: { email, password } })).json() as { accessToken: string };
    const headers = { Authorization: `Bearer ${login.accessToken}` };
    const sessions = await (await request.get(`${apiBase}/sessions?limit=100`, { headers })).json() as { items: Array<{ id: string; title: string }> };
    const session = sessions.items.find((item) => item.title === fixtureTitle);
    expect(session, 'the fixture archive holds the Claude Code fixture session').toBeTruthy();

    const topic = `Drill-down check ${Date.now()}`;
    const created = await request.post(`${apiBase}/memory/facts`, {
      headers,
      data: { sessionId: session!.id, markdown: 'Keep the native parent reference.', topic, turnStart: 1, turnEnd: 1 },
    });
    expect(created.status()).toBe(201);
    const fact = await created.json() as { id: string; turnStart: number; turnEnd: number };
    expect([fact.turnStart, fact.turnEnd]).toEqual([1, 1]);

    try {
      await signIn(page);
      await page.goto('/memory');
      await page.getByText(topic, { exact: true }).first().click();
      await page.getByRole('group', { name: 'Fact actions' }).getByRole('button', { name: 'Show source turns' }).click();

      await expect(page).toHaveURL(new RegExp(`/sessions/${session!.id}\\?turns=1$`));
      const cited = page.locator('li.turn-cited');
      await expect(cited.first()).toBeVisible();
      await expect(cited).toHaveCount(1);
      await expect(cited.first()).toHaveAttribute('data-ordinal', '1');
      await expect(cited.first()).toBeFocused();

      // The address is the link to share: opening it again lands on the same turns.
      await page.reload();
      await expect(page.locator('li.turn-cited[data-ordinal="1"]')).toBeVisible();
    } finally {
      await request.delete(`${apiBase}/memory/facts/${fact.id}`, { headers });
    }
  });
});
