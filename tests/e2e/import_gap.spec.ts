import { test, expect } from '@playwright/test';

const g = (...a: (string | number)[]) => a.join('\n');
const line = (x1: number, y1: number, x2: number, y2: number) =>
  g(0, 'LINE', 8, 'A', 10, x1, 20, y1, 11, x2, 21, y2);

test('raising the gap tolerance in the import dialog closes a gapped outline', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__app !== undefined);
  await page.evaluate(async () => {
    await (window as any).__app.newDoc();
    document.getElementById('file-manager-modal')!.style.display = 'none';
  });

  const dxf = g(0, 'SECTION', 2, 'ENTITIES',
    line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 10), line(0, 10, 0, 0.2),
    0, 'ENDSEC', 0, 'EOF');
  await page.locator('#dxf-file-input').setInputFiles(
    { name: 'gap.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });

  const layers = page.locator('#dxf-import-layers');
  const ok = page.locator('#dxf-import-ok');
  await expect(layers).toContainText('A (0 shapes)');
  // The open outline can only be imported as a reference line.
  const refs = page.locator('#dxf-import-refs');
  await refs.uncheck();
  await expect(ok).toBeDisabled();
  await refs.check();
  await expect(ok).toBeEnabled();

  await page.locator('#dxf-import-gap').fill('0.3');
  await page.locator('#dxf-import-gap').press('Tab');
  await expect(layers).toContainText('A (1 shapes)');
  await expect(layers).not.toContainText('open line/arc paths');

  await ok.click();
  await expect.poll(() => page.evaluate(() => (window as any).__app.history.state.shapes.length)).toBe(1);
});
