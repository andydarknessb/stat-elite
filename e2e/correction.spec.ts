import { expect, test, type Page } from '@playwright/test';
import { addFirstAthlete, endGame, openSummary, startGame, tapCourt } from './recorder';

const result = (page: Page) => page.getByRole('group', { name: 'Shot result' });
const edit = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true });
// a Spot far beyond the arc: a 3 whenever Three-Pointers are on
const tapDeep = (page: Page) => tapCourt(page, 50, 90);

test('a missed 3 removed and a made 3 added to the next Period moves the summary and the Games row', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MISS' }).click();
  await page.getByRole('button', { name: 'Next period' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await expect(page.getByRole('heading', { name: 'Edit Game' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Missed 3PT', exact: true }).click();
  await page.getByRole('button', { name: 'Add to Q2', exact: true }).click();
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  // the panel stays open after an entry, so a second one can follow
  await expect(page.getByRole('button', { name: 'Add to Q2', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Remove Made 3PT', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('3 PTS · FG 1/1 · FT 0/0 · 0 REB · 0 AST', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Half court: 1 made, 0 missed' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('button', { name: /Opponent/ })).toContainText('3 PTS · FG 1/1');
});

test('Cancel writes nothing: a removed row and a changed Opponent leave the summary as it was', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await tapCourt(page, 50, 40);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MISS' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);
  const line = '2 PTS · FG 1/2 · FT 0/0 · 0 REB · 0 AST';
  await expect(page.getByText(line, { exact: true })).toBeVisible();

  await edit(page).click();
  await page.getByRole('button', { name: 'Remove Missed 3PT', exact: true }).click();
  await page.getByLabel('Opponent', { exact: true }).fill('Lions');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Opponent', exact: true })).toBeVisible();
  await expect(page.getByText(line, { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Half court: 1 made, 1 missed' })).toBeVisible();
});

test('a changed Final Score shows on the summary and the Games row', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await tapCourt(page, 50, 40);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page, { teamLabel: 'Casey', teamScore: '2', opponentScore: '0' });
  await openSummary(page);

  await edit(page).click();
  await page.getByLabel('Casey score').fill('9');
  await page.getByLabel('Opponent score').fill('7');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('Casey 9 – Opponent 7')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('button', { name: /Opponent/ })).toContainText('9–7');
});

test('softball: a removed Strikeout and an added single with 1 RBI move hits and RBI', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page, { sport: 'softball' });
  await page.getByRole('button', { name: 'Strikeout', exact: true }).click();
  await page.getByRole('button', { name: '0 RBI', exact: true }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);
  await expect(page.getByText('H/AB 0/1 · 0 RBI · 0 R · 0 SB', { exact: true })).toBeVisible();

  await edit(page).click();
  await page.getByRole('button', { name: 'Remove Strikeout', exact: true }).click();
  await page.getByRole('button', { name: 'Add to Inn 1', exact: true }).click();
  await page.getByRole('group', { name: 'Outcome' }).getByRole('button', { name: '1B', exact: true }).click();
  await page.getByRole('button', { name: '1 RBI', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('H/AB 1/1 · 1 RBI · 0 R · 0 SB', { exact: true })).toBeVisible();
});

test('Edit is not offered on the live screen or Game Complete, and a Backlogged Game keeps its own Edit', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await expect(edit(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await expect(page.getByRole('region', { name: 'Game Complete' })).toBeVisible();
  await expect(edit(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Add past Game' }).click();
  await page.getByLabel('Opponent', { exact: true }).fill('Lions');
  await page.getByLabel('Date', { exact: true }).fill('2026-01-15');
  await page.getByLabel('Casey score').fill('40');
  await page.getByLabel('Opponent score').fill('32');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Casey 40 – Opponent 32')).toBeVisible();

  await edit(page).click();
  await expect(page.getByRole('heading', { name: 'Edit past Game' })).toBeVisible();
});

test('basketball: the Edit list has no Sub In or Sub Out rows', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await page.getByRole('button', { name: 'Sub In' }).click();
  await tapCourt(page, 50, 40);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  await page.getByRole('button', { name: 'Sub Out' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await expect(page.getByRole('button', { name: 'Remove Made 2PT', exact: true })).toBeVisible();
  await expect(page.getByText(/Sub In|Sub Out/)).toHaveCount(0);
});

test('softball: the Edit list has no Pitch row', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page, { sport: 'softball' });
  await page.getByRole('button', { name: 'Ball', exact: true }).click();
  await page.getByRole('button', { name: '2B', exact: true }).click();
  await page.getByRole('button', { name: '0 RBI', exact: true }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await expect(page.getByRole('button', { name: 'Remove 2B', exact: true })).toBeVisible();
  await expect(page.getByText('Ball', { exact: true })).toHaveCount(0);
});

test('with Three-pointers off, Add shows no Turn on 3PT', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page, { threePointers: 'Off' });
  await tapCourt(page, 50, 40);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await page.getByRole('button', { name: 'Add to Q1', exact: true }).click();
  await expect(result(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn on 3PT' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '3PT', exact: true })).toHaveCount(0);
});
