import { expect, test, type Browser, type Page } from '@playwright/test';

const HEADERS = { 'x-dota-bingo': '1' };

/** Titles of the 25 squares, in order. The free centre is "Free square". */
async function squares(page: Page): Promise<string[]> {
  const labels = await page.getByRole('gridcell').evaluateAll((cells) => cells.map((c) => c.getAttribute('aria-label') ?? ''));
  return labels.map((l) => l.replace(/, (not )?confirmed.*$/, ''));
}

async function joinAs(browser: Browser, roomUrl: string, name: string): Promise<Page> {
  const context = await browser.newContext(); // its own cookies: an independent guest
  const page = await context.newPage();
  await page.goto(roomUrl);
  await page.getByLabel('Display name').fill(name);
  await page.getByRole('button', { name: 'Join and deal my card' }).click();
  await expect(page.getByRole('gridcell')).toHaveCount(25);
  return page;
}

test('a full match: host sets up, three guests play, results are public', async ({ page: host, browser }) => {
  // 1. A host registers with an invite.
  await host.goto('/register');
  await expect(host.getByText('Hosting is by invitation.')).toBeVisible();
  await host.goto('/register?invite=e2e-invite-1');
  await host.getByLabel('Username').fill('caster_one');
  await host.getByLabel('Email').fill('caster@example.test');
  await host.getByLabel('Password').fill('a very good password');
  await host.getByRole('button', { name: 'Create account' }).click();
  await expect(host.getByRole('heading', { name: 'Host studio' })).toBeVisible();

  // 2. The host creates a room.
  await host.getByRole('link', { name: 'Create your first room' }).click();
  await host.getByLabel('Room name').fill('Grand Final Watch Party');
  await host.getByLabel('Tournament name').fill('The Test Invitational');
  await host.getByLabel('Team A').fill('Team Spirit');
  await host.getByLabel('Team B').fill('Team Liquid');
  await host.getByRole('button', { name: 'Create room and choose events' }).click();
  await expect(host.getByRole('heading', { name: 'Event library' })).toBeVisible();

  // 3. Standard and custom events.
  await expect(host.getByRole('button', { name: 'Open the lobby' })).toBeDisabled();
  await host.getByRole('button', { name: 'Quick fill' }).click();
  await expect(host.getByText('30 / 100')).toBeVisible();
  await host.getByRole('button', { name: 'Custom event' }).click();
  await host.getByLabel('Title on the card').fill('Crystal Maiden dies before 10:00');
  await host.getByLabel('What exactly counts').fill('Any death of Crystal Maiden before the clock shows 10:00.');
  await host.getByRole('button', { name: 'Add event' }).click();
  await expect(host.getByText('31 / 100')).toBeVisible();
  await expect(host.getByRole('button', { name: 'Remove Crystal Maiden dies before 10:00' })).toBeVisible();

  // 4. Open the lobby.
  await host.getByRole('button', { name: 'Open the lobby' }).click();
  await expect(host.getByRole('button', { name: 'Start match' })).toBeVisible();
  const roomUrl = (await host.locator('code').first().textContent())!;
  expect(roomUrl).toMatch(/\/room\/grand-final-watch-party-[a-z0-9]{4}$/);
  // The pool is frozen: the API refuses changes now.
  const roomId = host.url().split('/').pop()!;
  const frozen = await host.request.post(`/api/rooms/${roomId}/events`, {
    headers: { ...HEADERS, origin: new URL(host.url()).origin },
    data: { custom: { title: 'Too late', category: 'combat', rarity: 'common' } },
  });
  expect(frozen.status()).toBe(409);

  // 5. Three independent guests join.
  const [alice, bob, carol] = await Promise.all([joinAs(browser, roomUrl, 'Alice'), joinAs(browser, roomUrl, 'Bob'), joinAs(browser, roomUrl, 'Carol')]);
  await expect(host.getByText('3 joined · 3 cards')).toBeVisible();
  await expect(host.getByText('Alice', { exact: true })).toBeVisible();

  // 6. Cards are random, restorable and can be reshuffled.
  const first = await squares(alice);
  expect(first[12]).toBe('Free square');
  expect(new Set(first).size).toBe(25);
  expect(await squares(bob)).not.toEqual(first);
  await alice.reload();
  await expect(alice.getByRole('gridcell')).toHaveCount(25);
  expect(await squares(alice)).toEqual(first); // refresh keeps the card
  await alice.getByRole('button', { name: 'Reshuffle' }).click();
  await expect.poll(() => squares(alice)).not.toEqual(first);
  await bob.getByRole('button', { name: 'Reshuffle' }).click();

  // Chat reaches everyone.
  await bob.getByLabel('Message').fill('glhf everyone <b>not bold</b>');
  await bob.getByLabel('Message').press('Enter');
  await expect(alice.getByText('glhf everyone <b>not bold</b>')).toBeVisible();
  await expect(alice.locator('b', { hasText: 'not bold' })).toHaveCount(0);

  // 7. The host starts the match.
  const locked = await squares(alice);
  await host.getByRole('button', { name: 'Start match' }).click();
  await expect(host).toHaveURL(/\/live$/);

  // 8. Players can no longer reshuffle: no button, and the API refuses.
  for (const p of [alice, bob, carol]) {
    await expect(p.getByText('Your card is locked.')).toBeVisible();
    await expect(p.getByRole('button', { name: 'Reshuffle' })).toHaveCount(0);
  }
  const refused = await alice.request.post(`/api/rooms/${roomId}/my-card/reshuffle`, { headers: { ...HEADERS, origin: new URL(alice.url()).origin }, data: {} });
  expect(refused.status()).toBe(409);
  expect(await squares(alice)).toEqual(locked);

  // A late visitor can only spectate.
  const late = await (await browser.newContext()).newPage();
  await late.goto(roomUrl);
  await late.getByLabel('Display name').fill('Latecomer');
  await late.getByRole('button', { name: 'Join as spectator' }).click();
  await expect(late.getByText('You are spectating')).toBeVisible();
  await expect(late.getByRole('gridcell')).toHaveCount(0);

  // 9. The host confirms the five events of Alice's top row.
  const topRow = locked.slice(0, 5);
  for (const title of topRow) {
    await host.getByRole('button', { name: `Confirm ${title}`, exact: true }).click();
    await expect(host.getByRole('button', { name: `Undo ${title}`, exact: true })).toBeVisible();
  }

  // 10. Cards and leaderboards update live.
  await expect(alice.getByTestId('stat-score')).toHaveText('150');
  await expect(alice.getByTestId('stat-bingos')).toHaveText('1');
  await expect(alice.getByTestId('stat-rank')).toHaveText('#1');
  await expect(alice.getByRole('gridcell', { name: `${topRow[0]}, confirmed, part of a bingo line` })).toBeVisible();
  await expect(bob.getByRole('listitem').filter({ hasText: /Alice.*150/ }).first()).toBeVisible();
  await expect(carol.getByText(/Alice just achieved BINGO!/)).toBeVisible();
  await expect(host.getByRole('listitem').filter({ hasText: /Alice.*150/ }).first()).toBeVisible();
  await expect(alice.getByText(topRow[4]!, { exact: true }).last()).toBeVisible(); // in the event feed

  // 11. The host corrects a wrong confirmation.
  await host.getByRole('button', { name: `Undo ${topRow[2]}`, exact: true }).click();
  await expect(alice.getByTestId('stat-score')).toHaveText('40');
  await expect(alice.getByTestId('stat-bingos')).toHaveText('0');
  await expect(alice.getByRole('gridcell', { name: `${topRow[2]}, not confirmed` })).toBeVisible();
  await expect(bob.getByText(/^Correction: /)).toBeVisible();
  // ...and confirms it again once it really happens.
  await host.getByRole('button', { name: `Confirm ${topRow[2]}`, exact: true }).click();
  await expect(alice.getByTestId('stat-score')).toHaveText('150');

  // 12. The host ends the match, after a confirmation dialog.
  await host.getByRole('button', { name: 'End match' }).click();
  await expect(host.getByText('nothing can be changed')).toBeVisible();
  await host.getByRole('button', { name: 'End match and publish results' }).click();
  await expect(host).toHaveURL(/\/results$/);
  await expect(host.getByText('Final standings')).toBeVisible();
  await expect(host.getByText('Confirmation log')).toBeVisible();
  await expect(host.getByText('undone')).toBeVisible();

  // 13. Players get their final results and a public verified page.
  await expect(alice.getByRole('heading', { name: 'Final result' })).toBeVisible();
  await expect(alice.getByText(/You finished #1 of 3 players with 1 bingo and 150 points/)).toBeVisible();
  await expect(alice.getByRole('button', { name: 'Copy for Twitch chat' })).toBeVisible();
  const share = await alice.getByRole('link', { name: 'Share on X' }).getAttribute('href');
  expect(decodeURIComponent(share!)).toMatch(/I got 1 BINGO watching Team Spirit vs Team Liquid\. Finished #1 out of 3 players\. Dota Bingo: http.*\/card\//);

  const download = alice.waitForEvent('download');
  await alice.getByRole('button', { name: 'Download card' }).click();
  expect((await download).suggestedFilename()).toMatch(/^dota2-bingo-[a-z0-9]+\.png$/);

  const resultPath = await alice.getByRole('link', { name: 'Public result page' }).getAttribute('href');
  expect(resultPath).toMatch(/^\/card\/[a-z0-9]{10}$/);
  const visitor = await (await browser.newContext()).newPage(); // someone with no session at all
  await visitor.goto(resultPath!);
  await expect(visitor.getByRole('heading', { name: "Alice's card" })).toBeVisible();
  await expect(visitor.getByText('Host-verified result')).toBeVisible();
  await expect(visitor.getByText('#1 of 3')).toBeVisible();
  await expect(visitor.getByRole('gridcell', { name: /confirmed, part of a bingo line/ })).toHaveCount(5);
  await expect(visitor).toHaveTitle(/Alice's (bingo )?card/);

  // The finished room stays public and frozen.
  const after = await host.request.post(`/api/rooms/${roomId}/events/00000000-0000-4000-8000-000000000000/verify`, { headers: { ...HEADERS, origin: new URL(host.url()).origin }, data: {} });
  expect([404, 409]).toContain(after.status());
  await visitor.goto(roomUrl);
  await expect(visitor.getByText('This match is over')).toBeVisible();
});

test('hosting is gated and the landing page works without an account', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Watching Dota just got more interesting.' })).toBeVisible();
  await expect(page.getByText('unofficial fan project')).toBeVisible();
  // The sample card is playable.
  await expect(page.getByRole('gridcell')).toHaveCount(25);
  await page.getByRole('gridcell').nth(0).click();
  await expect(page.getByText('10 pts')).toBeVisible();

  await page.getByRole('link', { name: 'Create a bingo room' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(page.getByText('hosts@example.test')).toBeVisible();

  await page.goto('/register?invite=not-a-real-invite');
  await expect(page.getByText('This invite link has been used or has expired.')).toBeVisible();
  await page.goto('/room/does-not-exist');
  await expect(page.getByText('This room does not exist')).toBeVisible();
});
