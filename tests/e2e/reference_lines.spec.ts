import { test, expect, type Page } from '@playwright/test';

/** A DXF drawing with one open L-shaped path (two LINE entities), 10 mm legs. */
const OPEN_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'LINE', '8', '0', '10', '10', '20', '0', '11', '10', '21', '10',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__app !== undefined);
  await page.evaluate(() => (window as any).__app.resetForTests());
}

async function openImportDialog(page: Page): Promise<void> {
  await page.locator('#dxf-file-input').setInputFiles({
    name: 'underlay.dxf', mimeType: 'application/dxf', buffer: Buffer.from(OPEN_DXF),
  });
  await expect(page.locator('#dxf-import-modal')).toBeVisible();
}

const counts = (page: Page) => page.evaluate(() => {
  const s = (window as any).__app.history.state;
  return { shapes: s.shapes.length as number, references: s.references.length as number };
});

test('open lines are imported as reference lines that persist and can be removed', async ({ page }) => {
  await boot(page);
  await expect(page.locator('#reference-panel')).toBeHidden();

  await openImportDialog(page);
  await expect(page.locator('#dxf-import-refs-label')).toHaveText('Import 1 open lines as reference lines');
  await page.locator('#dxf-import-ok').click();

  await expect(page.locator('#reference-count')).toHaveText('1 line(s)');
  expect(await counts(page)).toEqual({ shapes: 0, references: 1 });

  // Saved with the document.
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForFunction(() => (window as any).__app !== undefined);
  await expect.poll(() => counts(page)).toEqual({ shapes: 0, references: 1 });

  await page.locator('#btn-reference-remove').click();
  await expect(page.locator('#reference-panel')).toBeHidden();
  await page.locator('#btn-undo').click();
  expect(await counts(page)).toEqual({ shapes: 0, references: 1 });
});

test('unchecking the option leaves nothing to import from an open-line drawing', async ({ page }) => {
  await boot(page);
  await openImportDialog(page);

  await page.locator('#dxf-import-refs').uncheck();

  await expect(page.locator('#dxf-import-ok')).toBeDisabled();
});
