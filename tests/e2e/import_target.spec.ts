import { test, expect, type Page } from '@playwright/test';

/** A DXF drawing with a single closed 10 mm square. */
const SQUARE_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '10', '20', '0', '10', '10', '20', '10', '10', '0', '20', '10',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__app !== undefined);
  await page.evaluate(() => (window as any).__app.resetForTests());
}

async function importSquare(page: Page, fileName: string): Promise<void> {
  await page.locator('#dxf-file-input').setInputFiles({
    name: fileName, mimeType: 'application/dxf', buffer: Buffer.from(SQUARE_DXF),
  });
  await page.locator('#dxf-import-ok').click();
  await expect(page.locator('#dxf-import-modal')).toBeHidden();
}

const shapeCount = (page: Page) =>
  page.evaluate(() => (window as any).__app.history.state.shapes.length as number);

test.describe('Import target document', () => {
  test('an empty Untitled document is reused and renamed after the file', async ({ page }) => {
    await boot(page);
    await importSquare(page, 'first.dxf');

    await expect(page.locator('#doc-name-label')).toHaveText('first');
    expect(await shapeCount(page)).toBe(1);
  });

  test('a non-empty document is kept and the drawing opens in a new one', async ({ page }) => {
    await boot(page);
    await importSquare(page, 'first.dxf');
    await importSquare(page, 'second.dxf');

    await expect(page.locator('#doc-name-label')).toHaveText('second');
    expect(await shapeCount(page)).toBe(1);

    await page.locator('#btn-file-menu').click();
    await page.locator('[data-action="open-doc"]').click();
    await page.locator('.fm-open-area', { hasText: 'first' }).click();
    await expect(page.locator('#doc-name-label')).toHaveText('first');
    expect(await shapeCount(page)).toBe(1);
  });

  test('cancelling the dialog creates no document', async ({ page }) => {
    await boot(page);
    await importSquare(page, 'first.dxf');
    await page.locator('#dxf-file-input').setInputFiles({
      name: 'second.dxf', mimeType: 'application/dxf', buffer: Buffer.from(SQUARE_DXF),
    });
    await page.locator('#dxf-import-cancel').click();

    await expect(page.locator('#doc-name-label')).toHaveText('first');
    await page.locator('#btn-file-menu').click();
    await page.locator('[data-action="open-doc"]').click();
    await expect(page.locator('.fm-doc-item')).toHaveCount(1);
  });
});

test.describe('Measure tool', () => {
  test('the second click fixes the measurement', async ({ page }) => {
    await boot(page);
    await page.keyboard.press('m');
    const box = (await page.locator('#main-canvas').boundingBox())!;
    const overlay = () =>
      page.evaluate(() => JSON.stringify((window as any).__app.activeTool.getMeasureOverlay()));

    await page.mouse.click(box.x + 100, box.y + 100);
    await page.mouse.click(box.x + 300, box.y + 200);
    const fixed = await overlay();
    await page.mouse.move(box.x + 500, box.y + 350);

    expect(await overlay()).toBe(fixed);
  });
});

test.describe('Browser translation', () => {
  test('user names are excluded from translation, also after renaming', async ({ page }) => {
    await boot(page);
    const label = page.locator('#doc-name-label');
    await expect(label).toHaveAttribute('translate', 'no');
    await expect(page.locator('.lyr-name').first()).toHaveAttribute('translate', 'no');

    await label.click();
    await page.locator('.doc-name-input').fill('renamed');
    await page.locator('.doc-name-input').press('Enter');

    await expect(label).toHaveText('renamed');
    await expect(label).toHaveAttribute('translate', 'no');
    await expect(label).toHaveClass('doc-name-label');
  });

  test('renaming in the file manager starts from the stored name, not the displayed text', async ({ page }) => {
    await boot(page);
    await page.locator('#btn-file-menu').click();
    await page.locator('[data-action="open-doc"]').click();
    // Simulate a translator rewriting the visible name.
    await page.locator('.fm-doc-name').evaluate((el) => { el.innerHTML = '<font>translated</font>'; });
    await page.locator('.fm-rename').click();

    await expect(page.locator('.fm-name-input')).toHaveValue('Untitled');
  });
});
