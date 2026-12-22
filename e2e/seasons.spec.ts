import { expect, test, type Page } from '@playwright/test';
import { addFirstAthlete, recordBasketballGame, recordSoftballGame } from './recorder';

// a local calendar day as YYYY-MM-DD, `back` days before today: a Game dated on a Season's start date belongs to that Season, so the earlier Game is dated yesterday
const day = (back = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** From Home: Edit, then a new Season with the given sport and number, saved. */
async function startSeason(page: Page, { sport = 'basketball', number }: { sport?: string; number: string }) {
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await page.getByLabel('Sport').selectOption(sport);
  await page.getByLabel('Number').fill(number);
  await page.getByRole('button', { name: 'Save' }).click();
}

test('starting a Season starts Home\'s season card from zero and shows its number, and both hold after a reload', async ({ page }) => {
  await addFirstAthlete(page, { name: 'Casey', number: '12' });
  await recordBasketballGame(page, day(1));

  const season = page.getByRole('region', { name: 'Season' });
  await expect(season).toContainText('1 Game');
  await expect(page.getByText('#12', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await expect(page.getByRole('heading', { name: 'Start a new Season' })).toBeVisible();
  await expect(page.getByLabel('Start date')).toHaveValue(day());
  await expect(page.getByLabel('Number')).toHaveValue('12');
  await page.getByLabel('Sport').selectOption('basketball');
  await page.getByLabel('Number').fill('7');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(season).toContainText('0 Games');
  await expect(page.getByText('#7', { exact: true })).toBeVisible();
  // the Game dated before the Season stays in Recent Games, under its Opponent
  await expect(page.getByRole('region', { name: 'Recent Games' })).toContainText('Opponent');

  await page.reload();
  await expect(season).toContainText('0 Games');
  await expect(page.getByText('#7', { exact: true })).toBeVisible();
});

test('an Athlete with no Game and a started Season shows the season card with zeros', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await expect(page.getByRole('region', { name: 'Season' })).toHaveCount(0);

  await startSeason(page, { number: '7' });
  const season = page.getByRole('region', { name: 'Season' });
  await expect(season).toBeVisible();
  await expect(season).toContainText('0 Games');
  await expect(page.getByText('#7', { exact: true })).toBeVisible();
});

test('the number beside the Athlete follows the sport the season card shows', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await recordBasketballGame(page, day(1));
  await recordSoftballGame(page, 'Casey', day(1));
  await startSeason(page, { number: '7' });

  const season = page.getByRole('region', { name: 'Season' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await season.getByRole('button', { name: 'Softball' }).click();
  await expect(page.getByText('#12', { exact: true })).toBeVisible();
  await expect(page.getByText('#7', { exact: true })).toHaveCount(0);

  await season.getByRole('button', { name: 'Basketball' }).click();
  await expect(page.getByText('#7', { exact: true })).toBeVisible();
});

test('a second Season in the same sport on the same start date is refused, and Cancel returns to Edit Athlete', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await expect(page.getByLabel('Number')).toHaveValue('7');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toHaveText('Could not start the Season. This sport already has one starting on that date.');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Athlete' })).toBeVisible();
});

test('changing the Sport in the Season form refills the number with that sport\'s last number', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await expect(page.getByLabel('Number')).toHaveValue('7');
  await page.getByLabel('Sport').selectOption('softball');
  await expect(page.getByLabel('Number')).toHaveValue('12');
  await page.getByLabel('Number').fill('33');
  // the refill replaces what was typed: back to basketball gives its last number, 7
  await page.getByLabel('Sport').selectOption('basketball');
  await expect(page.getByLabel('Number')).toHaveValue('7');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Athlete' })).toBeVisible();
});
test('Edit Athlete lists a sport\'s Seasons: the started one to now, then the first one before it, each with its number', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await recordBasketballGame(page, day(1));
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await expect(list.getByRole('listitem')).toHaveCount(2);

  const started = list.getByRole('listitem').nth(0);
  await expect(started).toContainText(/Basketball \w{3} \d{4} to now/);
  await expect(started).toContainText('#7');
  await expect(started.getByRole('button', { name: /^Edit Basketball/ })).toHaveCount(1);
  await expect(started.getByRole('button', { name: /^Remove Basketball/ })).toHaveCount(1);

  const first = list.getByRole('listitem').nth(1);
  await expect(first).toContainText(/Basketball Before \w{3} \d{4}/);
  await expect(first).toContainText('#12');
  await expect(first.getByRole('button')).toHaveCount(0);
});

test('Remove on the started Season leaves the first Season\'s row, and Home shows the Athlete\'s own number', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await recordBasketballGame(page, day(1));
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await list.getByRole('button', { name: /^Remove Basketball/ }).click();
  await expect(page.getByText(/^Remove Basketball \w{3} \d{4} to now\? Its Games go back into the Season before it\.$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Season' })).toBeInViewport();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove Season' }).click();
  // the confirm card closes with the Season, so the Cancel below is the Edit Athlete form's alone
  await expect(page.getByText('Its Games go back into the Season before it.')).toHaveCount(0);
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByRole('listitem')).toContainText('Basketball Up to now');
  await expect(list.getByRole('listitem')).toContainText('#12');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('#12', { exact: true })).toBeVisible();
  await expect(page.getByText('#7', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Season', exact: true })).toContainText('1 Game');
});

test('the number hint names the Athlete\'s number', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByText('New number this season? Start a new Season below and old Games keep #12')).toBeVisible();
});

test('an Athlete with no number has no hint', async ({ page }) => {
  await addFirstAthlete(page);
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Athlete' })).toBeVisible();
  await expect(page.getByText(/New number this season/)).toHaveCount(0);
});

test('editing a Season changes its number in the list and on Home', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await list.getByRole('button', { name: /^Edit Basketball/ }).click();
  await expect(page.getByRole('heading', { name: 'Edit Season' })).toBeVisible();
  await expect(page.getByLabel('Sport')).toBeDisabled();
  await expect(page.getByLabel('Sport')).toHaveValue('basketball');
  await expect(page.getByLabel('Number')).toHaveValue('7');
  await page.getByLabel('Number').fill('9');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('heading', { name: 'Edit Athlete' })).toBeVisible();
  await expect(list.getByRole('listitem').nth(0)).toContainText('#9');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('#9', { exact: true })).toBeVisible();
});

test('Keep Season leaves the Season in the list', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await list.getByRole('button', { name: /^Remove Basketball/ }).click();
  await expect(page.getByText('Its Games go back into the Season before it.')).toBeVisible();
  await page.getByRole('button', { name: 'Keep Season' }).click();
  await expect(page.getByText('Its Games go back into the Season before it.')).toHaveCount(0);
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('button', { name: 'Remove Season' })).toHaveCount(0);

  // the Season is still there: its row's Remove opens the card again, and Remove Season removes it with no alert
  await list.getByRole('button', { name: /^Remove Basketball/ }).click();
  await page.getByRole('button', { name: 'Remove Season' }).click();
  // this Athlete has no Game, so with its one started Season removed the sport has no Season to list
  await expect(list).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('moving a Season onto another Season\'s start date is refused with its own words', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  // a second basketball Season, dated yesterday: the Season started today stays the current one
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await page.getByLabel('Start date').fill(day(1));
  await page.getByLabel('Number').fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('#7', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await list.getByRole('listitem').filter({ hasText: '#5' }).getByRole('button', { name: /^Edit Basketball/ }).click();
  await expect(page.getByRole('heading', { name: 'Edit Season' })).toBeVisible();
  await page.getByLabel('Start date').fill(day());
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toHaveText('Could not save the Season. This sport already has one starting on that date.');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Athlete' })).toBeVisible();
  await expect(list.getByRole('listitem').filter({ hasText: '#5' })).toHaveCount(1);
});

test('the confirm card opens in view under the row it belongs to, however long the list', async ({ page }) => {
  await addFirstAthlete(page, { number: '12' });
  await recordSoftballGame(page, 'Casey', day(1));
  await recordBasketballGame(page, day(1));
  // three basketball Seasons on three dates (today's by the helper, two by hand), and a softball one today
  await startSeason(page, { number: '7' });
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await page.getByLabel('Start date').fill(day(2));
  await page.getByLabel('Number').fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Start a new Season' }).click();
  await page.getByLabel('Start date').fill(day(4));
  await page.getByLabel('Number').fill('4');
  await page.getByRole('button', { name: 'Save' }).click();
  await startSeason(page, { sport: 'softball', number: '3' });

  await page.getByRole('button', { name: 'Edit' }).click();
  const list = page.getByRole('region', { name: 'Seasons' });
  await expect(list.getByRole('listitem')).toHaveCount(6);
  const first = list.getByRole('listitem').nth(0);
  await first.getByRole('button', { name: /^Remove Basketball/ }).click();
  await expect(page.getByRole('button', { name: 'Remove Season' })).toBeInViewport();
  await expect(first).toContainText('Its Games go back into the Season before it.');
  await expect(page.getByRole('button', { name: 'Keep Season' })).toBeInViewport();

  await page.getByRole('button', { name: 'Keep Season' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(6);
});

// two basketball Seasons: two Games yesterday in the first Season, then a Season started today (#7) with one Game today
async function twoSeasons(page: Page) {
  await addFirstAthlete(page, { number: '12' });
  await recordBasketballGame(page, day(1));
  await recordBasketballGame(page, day(1));
  await startSeason(page, { number: '7' });
  await expect(page.getByText('#7', { exact: true })).toBeVisible();
  await recordBasketballGame(page);
}

/** From Home: the Games tab, with Basketball chosen. */
async function openBasketballOnGamesTab(page: Page) {
  await page.getByRole('button', { name: 'Games', exact: true }).click();
  await page.getByRole('button', { name: 'Basketball', exact: true }).click();
}

test('a sport with one Season shows no Season picker on the Games tab', async ({ page }) => {
  await addFirstAthlete(page);
  await recordBasketballGame(page);
  await openBasketballOnGamesTab(page);

  await expect(page.getByRole('group', { name: 'Seasons' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Season', exact: true })).toBeVisible();
});

test("with two Seasons the picker opens on the current one, and its tiles and rows are that Season's only", async ({ page }) => {
  await twoSeasons(page);
  await openBasketballOnGamesTab(page);

  const picker = page.getByRole('group', { name: 'Seasons' });
  await expect(picker.getByRole('button')).toHaveCount(2);
  await expect(picker.getByRole('button').nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('button').nth(0)).toHaveText(/to now$/);
  await expect(picker.getByRole('button').nth(1)).toHaveText(/^Before /);

  const season = page.getByRole('region', { name: 'Season', exact: true });
  await expect(season.locator('dl > div', { hasText: 'Points' })).toContainText('3');
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(1);
});

test('choosing the earlier Season shows its tiles and its Games only', async ({ page }) => {
  await twoSeasons(page);
  await openBasketballOnGamesTab(page);

  const picker = page.getByRole('group', { name: 'Seasons' });
  const earlier = picker.getByRole('button', { name: /^Before / });
  await earlier.click();
  await expect(earlier).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('button', { name: /to now$/ })).toHaveAttribute('aria-pressed', 'false');

  const season = page.getByRole('region', { name: 'Season', exact: true });
  await expect(season.locator('dl > div', { hasText: 'Points' })).toContainText('6');
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(2);
});

test('All lists the Games of both Seasons', async ({ page }) => {
  await twoSeasons(page);
  await openBasketballOnGamesTab(page);
  // Basketball shows the current Season only: the picker, and its one Game
  await expect(page.getByRole('group', { name: 'Seasons' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(1);

  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(3);
  await expect(page.getByRole('group', { name: 'Seasons' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Season', exact: true })).toHaveCount(0);
});

test('choosing All or another sport forgets the Season chosen', async ({ page }) => {
  await twoSeasons(page);
  await recordSoftballGame(page, 'Casey', day(1));
  await openBasketballOnGamesTab(page);

  const picker = page.getByRole('group', { name: 'Seasons' });
  await picker.getByRole('button', { name: /^Before / }).click();
  await expect(picker.getByRole('button', { name: /^Before / })).toHaveAttribute('aria-pressed', 'true');

  // All, then Basketball again: the current Season is chosen once more, with its one Game
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Basketball', exact: true }).click();
  await expect(picker.getByRole('button', { name: /to now$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(1);

  // the earlier Season again, then Softball, then Basketball: the current Season again
  await picker.getByRole('button', { name: /^Before / }).click();
  await page.getByRole('button', { name: 'Softball', exact: true }).click();
  await page.getByRole('button', { name: 'Basketball', exact: true }).click();
  await expect(picker.getByRole('button', { name: /to now$/ })).toHaveAttribute('aria-pressed', 'true');
});

test('Back from a Game summary returns to the sport and the Season chosen on the Games tab', async ({ page }) => {
  await twoSeasons(page);
  await openBasketballOnGamesTab(page);
  const picker = page.getByRole('group', { name: 'Seasons' });
  await picker.getByRole('button', { name: /^Before / }).click();
  await page.getByRole('button', { name: /Opponent/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Opponent' })).toBeVisible();

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Basketball', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('button', { name: /^Before / })).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('button', { name: /to now$/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: /Opponent/ })).toHaveCount(2);
});

test('a second Athlete opens the Games tab on All, not on the sport and Season the first Athlete chose', async ({ page }) => {
  await twoSeasons(page);
  await openBasketballOnGamesTab(page);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Add Athlete' }).click();
  await page.getByLabel('Athlete name').fill('Dana');
  await page.getByRole('button', { name: 'Add Athlete' }).click();
  await expect(page.getByRole('heading', { name: 'Dana' })).toBeVisible();

  await page.getByRole('button', { name: 'Games', exact: true }).click();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Seasons' })).toHaveCount(0);
});
