import { test, expect, type Page } from '@playwright/test';

/** A DXF drawing with one open L-shaped path (two LINE entities), 10 mm legs. */
const OPEN_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'LINE', '8', '0', '10', '10', '20', '0', '11', '10', '21', '10',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

// `window.__app` is an untyped test hook, hence the `any` casts below.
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
  await expect(page.locator('#dxf-import-refs-label')).toHaveText('Import 1 lines as reference lines');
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

test('the canvas follows the visibility of reference lines', async ({ page }) => {
  await boot(page);
  await openImportDialog(page);
  await page.locator('#dxf-import-ok').click();
  await expect(page.locator('#reference-panel')).toBeVisible();

  const start = await page.evaluate(() => (window as any).__app.history.state.references[0].points[0]);
  // Pixels across the leg that starts at that point.
  const pixels = () => page.evaluate(async (point) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const s = (window as any).__app.history.state;
    const canvas = document.getElementById('main-canvas') as HTMLCanvasElement;
    const scale = canvas.width / canvas.clientWidth;
    const x = Math.round((point.x * s.zoom + s.panX + 20) * scale);
    const y = Math.round((point.y * s.zoom + s.panY) * scale);
    return Array.from(canvas.getContext('2d')!.getImageData(x, y - 3, 1, 7).data);
  }, start);
  // Edge may switch the canvas to software rendering after a read, shifting colours slightly.
  const differ = (a: number[], b: number[]) => a.some((v, i) => Math.abs(v - b[i]) > 8);
  const shown = await pixels();

  await page.locator('#reference-show').uncheck();
  const hidden = await pixels();
  expect(differ(hidden, shown)).toBe(true);

  await page.locator('#reference-show').check();
  expect(differ(await pixels(), shown)).toBe(false);

  await page.locator('#btn-reference-remove').click();
  expect(differ(await pixels(), hidden)).toBe(false);
});

test('shapes that collapse when scaled down become reference lines', async ({ page }) => {
  await boot(page);
  // A 10 x 0.1 outline: read as micrometres it has no height left.
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
    '10', '0', '20', '0', '10', '10', '20', '0', '10', '10', '20', '0.1', '10', '0', '20', '0.1',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
  await page.locator('#dxf-file-input').setInputFiles({
    name: 'tiny.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf),
  });
  await page.locator('#dxf-import-unit').selectOption('um');
  await page.locator('#dxf-import-ok').click();

  await expect(page.locator('#reference-panel')).toBeVisible();
  expect(await counts(page)).toEqual({ shapes: 0, references: 1 });
});

test('unchecking the option leaves nothing to import from an open-line drawing', async ({ page }) => {
  await boot(page);
  await openImportDialog(page);

  await page.locator('#dxf-import-refs').uncheck();

  await expect(page.locator('#dxf-import-ok')).toBeDisabled();
});

test('hidden objects are imported only when requested', async ({ page }) => {
  await boot(page);
  // One visible and one invisible (group code 60) circle.
  const dxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '1',
    '0', 'CIRCLE', '8', '0', '60', '1', '10', '5', '20', '0', '40', '1',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
  const load = () => page.locator('#dxf-file-input').setInputFiles({
    name: 'hidden.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf),
  });

  await load();
  await expect(page.locator('#dxf-import-hidden-label')).toHaveText('Also import hidden objects (1)');
  await expect(page.locator('#dxf-import-layers')).toContainText('(1 shapes)');
  await page.locator('#dxf-import-hidden').check();
  await expect(page.locator('#dxf-import-layers')).toContainText('(2 shapes)');
  await page.locator('#dxf-import-ok').click();
  await expect.poll(() => counts(page)).toEqual({ shapes: 2, references: 0 });

  // The option starts unchecked again.
  await load();
  await expect(page.locator('#dxf-import-hidden')).not.toBeChecked();
});
