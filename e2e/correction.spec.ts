import { expect, test, type Page } from '@playwright/test';
import { addFirstAthlete, endGame, openSummary, startGame, tapCourt } from './recorder';

const result = (page: Page) => page.getByRole('group', { name: 'Shot result' });
const edit = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true });
// a Spot far beyond the arc: a 3 whenever Three-Pointers are on
const tapDeep = (page: Page) => tapCourt(page, 50, 90);
// the Zone of a Shot at the key (tapCourt 50, 40) and beyond the arc (tapDeep): a Shot row names it
const KEY = 'Mid-range center';
const DEEP = 'Three-point center';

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
  await page.getByRole('button', { name: `Remove Missed 3PT · ${DEEP}`, exact: true }).click();
  await expect(page.getByRole('button', { name: /^Remove Missed 3PT/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add to Q2', exact: true }).click();
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  // the panel stays open after an entry, so a second one can follow; its button reads Close while it is open
  await expect(page.getByRole('button', { name: 'Close Q2', exact: true })).toHaveAttribute('aria-expanded', 'true');
  // the added row sits in Q2's section
  await expect(page.getByRole('region', { name: 'Q2', exact: true }).getByRole('button', { name: `Remove Made 3PT · ${DEEP}`, exact: true })).toBeVisible();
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
  await page.getByRole('button', { name: `Remove Missed 3PT · ${DEEP}`, exact: true }).click();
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

test('an edited Opponent and date save, the summary shows the new Opponent, and the Games row moves to its date group', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  // the quiet hint says what a save needs, and Save waits for it
  await page.getByLabel('Opponent', { exact: true }).fill('');
  await expect(page.getByText('Opponent, Date and Final Score are needed to save.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Opponent', { exact: true }).fill('Lions');
  await page.getByLabel('Date', { exact: true }).fill('2026-01-15');
  await expect(page.getByText('Opponent, Date and Final Score are needed to save.', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Lions', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('region', { name: 'Earlier', exact: true }).getByRole('button', { name: /Lions/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(0);
});

test('a pending Event removed before Save is not written, and the one left is', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await page.getByRole('button', { name: 'Add to Q1', exact: true }).click();
  await tapCourt(page, 50, 40);
  await result(page).getByRole('button', { name: 'MAKE' }).click();
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MISS' }).click();
  await page.getByRole('button', { name: `Remove Made 2PT · ${KEY}`, exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByRole('img', { name: 'Half court: 0 made, 1 missed' })).toBeVisible();
  await expect(page.getByText('0 PTS · FG 0/1 · FT 0/0 · 0 REB · 0 AST', { exact: true })).toBeVisible();
});

test('a Free Throw and a stat tile added in Edit count on the summary, and an entry panel counts only its own Period', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await page.getByRole('button', { name: 'Next period' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await page.getByRole('button', { name: 'Add to Q1', exact: true }).click();
  await page.getByRole('group', { name: 'Free Throw' }).getByRole('button', { name: 'MAKE' }).click();
  await expect(page.getByRole('group', { name: 'Free Throw' })).toContainText('1/1');
  await page.getByRole('button', { name: /^OREB \d+$/ }).click();
  // Q2's panel counts Q2's own Events, so none yet
  await page.getByRole('button', { name: 'Close Q1', exact: true }).click();
  await page.getByRole('button', { name: 'Add to Q2', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Free Throw' })).toContainText('0/0');
  await expect(page.getByRole('button', { name: 'OREB 0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('1 PTS · FG 0/0 · FT 1/1 · 1 REB · 0 AST', { exact: true })).toBeVisible();
});

test('softball: a stolen 2nd added in Edit counts as a stolen base', async ({ page }) => {
  await addFirstAthlete(page);
  await startGame(page, { sport: 'softball' });
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  await edit(page).click();
  await page.getByRole('button', { name: 'Add to Inn 1', exact: true }).click();
  const base = page.getByRole('group', { name: 'Base', exact: true });
  await base.getByRole('button', { name: 'Stole', exact: true }).click();
  await base.getByRole('button', { name: '2nd', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove 2nd (Stole)', exact: true })).toBeVisible();
  await expect(base.getByRole('button', { name: 'Stole', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('H/AB 0/0 · 0 RBI · 0 R · 1 SB', { exact: true })).toBeVisible();
});

test('a Remove another phone already saved is dropped from this Save, and the rest still saves', async ({ page, context }) => {
  await addFirstAthlete(page);
  await startGame(page);
  await tapDeep(page);
  await result(page).getByRole('button', { name: 'MISS' }).click();
  await page.getByRole('button', { name: 'End Game' }).click();
  await endGame(page);
  await openSummary(page);

  // this tab hides the Shot; another tab on this store removes it, adds a made 2 and saves first
  await edit(page).click();
  await page.getByRole('button', { name: `Remove Missed 3PT · ${DEEP}`, exact: true }).click();
  const other = await context.newPage();
  // goto, not openApp: this tab shares the first tab's store and its remembered account
  await other.goto('/');
  await other.getByRole('button', { name: 'Games', exact: true }).click();
  await other.getByRole('button', { name: /Opponent/ }).click();
  await other.getByRole('button', { name: 'Edit', exact: true }).click();
  await other.getByRole('button', { name: `Remove Missed 3PT · ${DEEP}`, exact: true }).click();
  await other.getByRole('button', { name: 'Add to Q1', exact: true }).click();
  await tapCourt(other, 50, 40);
  await result(other).getByRole('button', { name: 'MAKE' }).click();
  await other.getByRole('button', { name: 'Save', exact: true }).click();

  // this tab sees that save arrive, then its own Free Throw saves with the other phone's made 2
  await expect(page.getByRole('button', { name: `Remove Made 2PT · ${KEY}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add to Q1', exact: true }).click();
  await page.getByRole('group', { name: 'Free Throw' }).getByRole('button', { name: 'MAKE' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Opponent', exact: true })).toBeVisible();
  await expect(page.getByText('3 PTS · FG 1/1 · FT 1/1 · 0 REB · 0 AST', { exact: true })).toBeVisible();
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
  await expect(page.getByRole('button', { name: `Remove Made 2PT · ${KEY}`, exact: true })).toBeVisible();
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
