import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket, quote } from './market';

const SPOT = 358.54;
const EXPIRIES = ['2027-01-15', '2027-01-22', '2027-02-19', '2027-03-19'];
const STRIKES = Array.from({ length: 31 }, (_, i) => 210 + i * 10);

function contract(kind: 'call' | 'put', strike: number) {
  const intrinsic = Math.max(0, kind === 'call' ? SPOT - strike : strike - SPOT);
  const mid = intrinsic + 9 * Math.exp(-(((strike - SPOT) / 35) ** 2));
  return {
    contract: `${kind}${strike}`,
    strike,
    last: +mid.toFixed(2),
    // The far 510 strike has no market: dashes, nothing to click.
    bid: strike === 510 ? null : +Math.max(0.01, mid * 0.99).toFixed(2),
    ask: strike === 510 ? null : +(mid * 1.01 + 0.02).toFixed(2),
    change: 0,
    volume: 100 + ((strike * 7) % 900),
    openInterest: 500 + ((strike * 13) % 9000),
    iv: 0.27,
    itm: kind === 'call' ? strike < SPOT : strike > SPOT,
  };
}

async function open(page: Page) {
  const asked: string[] = [];
  await mockMarket(page, { quotes: { AAPL: quote('AAPL', SPOT, 361.07) } });
  await page.route('**/api/options/AAPL*', (route) => {
    const expiry = new URL(route.request().url()).searchParams.get('expiry') ?? EXPIRIES[0]!;
    asked.push(expiry);
    const i = EXPIRIES.indexOf(expiry);
    const move = 15.8 * (1 + i * 0.3);
    return route.fulfill({
      json: {
        symbol: 'AAPL',
        currency: 'USD',
        spot: SPOT,
        expiries: EXPIRIES,
        expiry,
        calls: STRIKES.map((k) => contract('call', k)),
        puts: STRIKES.map((k) => contract('put', k)),
        summary: {
          daysToExpiry: 18 + i * 7,
          atmStrike: 360,
          atmIv: 0.27,
          expectedMove: move,
          expectedMovePct: (move / SPOT) * 100,
          upper: SPOT + move,
          lower: SPOT - move,
          straddle: 18.2,
          putCallVolume: 0.82,
          putCallOi: 1.1,
        },
      },
    });
  });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Options' }).click();
  await expect(page.getByTestId('opt-chain')).toBeVisible();
  return asked;
}

test('chain clicks build legs that show in the payoff', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const asked = await open(page);
  const panel = page.getByTestId('opt-panel');
  if ((await panel.boundingBox())!.width < 821) await page.getByTestId('section-size').click();

  // Scrolled to the money, side by side with the payoff.
  await expect(page.getByTestId('opt-row-360')).toBeInViewport();
  await expect(page.getByTestId('opt-row-210')).not.toBeInViewport();
  const chain = (await page.getByTestId('opt-chain').boundingBox())!;
  const builder = (await page.getByTestId('opt-builder').boundingBox())!;
  expect(builder.x).toBeGreaterThan(chain.x + chain.width - 2);

  const buy = page.getByRole('button', { name: /^Buy the 360 call at/ });
  await buy.click();
  await buy.click();
  await page.getByRole('button', { name: /^Sell the 390 call at/ }).click();
  await expect(page.getByTestId('opt-sb-leg')).toHaveCount(2);
  await expect(page.getByTestId('opt-sb-count').first()).toHaveText('2');
  await expect(page.getByTestId('opt-mark')).toHaveCount(2);
  await expect(page.getByTestId('opt-payoff')).toBeVisible();
  await expect(page.getByTestId('opt-sb-summary')).toContainText('You pay');

  // Missing quotes are dashes without a button.
  await expect(page.getByTestId('opt-row-510').getByRole('button')).toHaveCount(0);

  await page.getByTestId('opt-sb-less').first().click();
  await expect(page.getByTestId('opt-sb-count').first()).toHaveText('1');
  await page.getByTestId('opt-sb-edit').first().click();
  await page.getByTestId('opt-sb-strike').selectOption('350');
  await expect(page.getByTestId('opt-sb-leg').first()).toContainText('350');
  await page.getByTestId('opt-sb-remove').first().click();
  await expect(page.getByTestId('opt-sb-leg')).toHaveCount(1);

  // Only loaded chains have an expected move; choosing an expiry loads just that one.
  expect(new Set(asked)).toEqual(new Set([EXPIRIES[0]]));
  await expect(page.getByTestId(`opt-expiry-${EXPIRIES[2]}`)).not.toContainText('%');
  await page.getByTestId(`opt-expiry-${EXPIRIES[2]}`).click();
  await expect(page.getByTestId(`opt-expiry-${EXPIRIES[2]}`)).toContainText('%');
  await expect(page.getByTestId(`opt-expiry-${EXPIRIES[0]}`)).toContainText('%');
  expect(new Set(asked)).toEqual(new Set([EXPIRIES[0], EXPIRIES[2]]));
});

test('templates, column choice and saved strategies', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const strategy = page.getByTestId('opt-sb-template');
  await strategy.selectOption('bull_call_spread');
  await expect(page.getByTestId('opt-sb-leg')).toHaveCount(2);
  await expect(strategy).toHaveValue('bull_call_spread');
  await expect(strategy.locator('option[value="calendar_call_spread"]')).toHaveCount(1);

  await page.getByTestId('opt-view').click();
  await page.getByTestId('opt-view-activity').click();
  await expect(page.getByTestId('opt-row-360').getByRole('button')).toHaveCount(0);
  await page.getByTestId('opt-view-quotes').click();
  await page.keyboard.press('Escape');

  await page.getByTestId('opt-sb-saved-toggle').click();
  await page.getByTestId('opt-sb-name').fill('Spread');
  await page.getByTestId('opt-sb-save').click();
  await page.getByTestId('opt-sb-clear').click();
  await expect(page.getByTestId('opt-sb-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Load Spread' }).click();
  await expect(page.getByTestId('opt-sb-leg')).toHaveCount(2);

  await page.getByTestId('opt-smile-toggle').click();
  await expect(page.getByTestId('opt-smile')).toBeVisible();
});

test('docked, a bar says what a click added and jumps to the payoff', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const panel = page.getByTestId('opt-panel');
  if ((await panel.boundingBox())!.width > 820) await page.getByTestId('section-size').click();
  await expect(page.getByTestId('opt-legbar')).toHaveCount(0);
  await page.getByRole('button', { name: /^Buy the 360 call at/ }).click();
  const bar = page.getByTestId('opt-legbar');
  await expect(bar).toContainText('1 leg, you pay $');
  await expect(bar).toBeInViewport();
  await bar.click();
  await expect(page.getByTestId('opt-payoff')).toBeInViewport();
});
