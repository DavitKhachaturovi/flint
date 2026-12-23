import { expect, type Page } from '@playwright/test';

/**
 * NAV-01, D-156: opens the palette (Ctrl+K) and types `text` into it: once its field has the keys,
 * and until it holds all of it. Typed blind, a palette that didn't open sends the text to the page,
 * where letters are shortcuts, and the test fails later on something else.
 */
export async function typeInPalette(page: Page, text: string): Promise<void> {
  const field = page.locator('.palette[aria-label="Search or run a command"] .palette-field');
  await page.keyboard.press('Control+k');
  await expect(field).toBeFocused();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}
