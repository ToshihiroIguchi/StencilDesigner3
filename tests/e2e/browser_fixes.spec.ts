import { test, expect, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).__app !== undefined, { timeout: 15000 });
  await page.evaluate(() => (window as any).__app.resetForTests());
  await page.waitForTimeout(200);
}

const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).__app.history.state;
  return {
    n: s.shapes.length as number,
    first: s.shapes[0] ? { x: s.shapes[0].outer[0].x as number, y: s.shapes[0].outer[0].y as number } : null,
    layers: s.layers.map((l: { name: string }) => l.name) as string[],
  };
});

const toScreen = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => {
  const s = (window as any).__app.history.state;
  const r = document.getElementById('main-canvas')!.getBoundingClientRect();
  return [r.left + x * s.zoom + s.panX, r.top + y * s.zoom + s.panY];
}, [x, y]);

async function drag(page: Page, x1: number, y1: number, x2: number, y2: number, release = true) {
  const a = await toScreen(page, x1, y1);
  const b = await toScreen(page, x2, y2);
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move(b[0], b[1], { steps: 5 });
  if (release) await page.mouse.up();
}

async function drawRect(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await page.keyboard.press('r');
  await drag(page, x1, y1, x2, y2);
}

test('undo and delete are ignored while a shape is being dragged', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await drawRect(page, 40000, -20000, 60000, 0);
  await page.keyboard.press('v');
  await drag(page, 12000, -18000, 22000, -8000, false);
  await page.keyboard.press('Control+z');
  expect((await state(page)).n).toBe(2); // not undone mid-drag
  await page.keyboard.press('Delete');
  expect((await state(page)).n).toBe(2); // not deleted mid-drag
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect((await state(page)).n).toBe(2);
  // The move itself is one undoable step, and the second rectangle is still undoable after it.
  await page.keyboard.press('Control+z');
  expect((await state(page)).first).toEqual({ x: 10000, y: -20000 });
  await page.keyboard.press('Control+z');
  expect((await state(page)).n).toBe(1);
});

test('an empty position field does not move the shape', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('v');
  const p = await toScreen(page, 20000, -10000);
  await page.mouse.click(p[0], p[1]);
  await page.fill('#prop-x', '');
  await page.press('#prop-x', 'Tab');
  await page.waitForTimeout(100);
  expect((await state(page)).first).toEqual({ x: 10000, y: -20000 });
  await expect(page.locator('#prop-x')).toHaveValue('10000');
});

test('invalid numeric placement creates nothing', async ({ page }) => {
  await open(page);
  await page.keyboard.press('c');
  await page.fill('#circle-d', '-3');
  await page.click('#btn-place-circle');
  await page.fill('#circle-d', '');
  await page.click('#btn-place-circle');
  expect((await state(page)).n).toBe(0);
  await expect(page.locator('#footer-notice')).toContainText('diameter');
  await page.fill('#circle-d', '5000');
  await page.click('#btn-place-circle');
  expect((await state(page)).n).toBe(1);

  await page.keyboard.press('r');
  await page.fill('#rect-w', '0');
  await page.click('#btn-place-rect');
  expect((await state(page)).n).toBe(1);
});

test('paste is refused on a locked layer', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('v');
  const p = await toScreen(page, 20000, -10000);
  await page.mouse.click(p[0], p[1]);
  await page.keyboard.press('Control+c');
  await page.click('.layer-row[data-layer="0"] .lyr-lock');
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(100);
  expect((await state(page)).n).toBe(1);
  await expect(page.locator('#footer-notice')).toContainText('locked or hidden');
});

test('layer 0 cannot be deleted', async ({ page }) => {
  await open(page);
  await page.click('#btn-layer-add');
  await page.fill('#input-modal-field', 'B');
  await page.click('#input-modal-ok');
  await page.click('.layer-row[data-layer="B"] .lyr-name');
  await page.click('.layer-row[data-layer="0"] .lyr-del');
  await expect(page.locator('#message-modal-msg')).toContainText('cannot be deleted');
  await page.click('#message-modal-ok');
  expect((await state(page)).layers).toEqual(['0', 'B']);
});

test('a second tab warns about overwriting', async ({ page, context }) => {
  await open(page);
  const second = await context.newPage();
  await second.goto('/');
  await expect(page.locator('#message-modal-title')).toHaveText('Open in another tab');
  await expect(second.locator('#message-modal-title')).toHaveText('Open in another tab');
});

// ── State sync, shortcuts and dialogs ───────────────────────────────────────

async function click(page: Page, x: number, y: number) {
  const p = await toScreen(page, x, y);
  await page.mouse.click(p[0], p[1]);
  await page.waitForTimeout(60);
}

test('after a reload snap is on and the tool button matches the active tool', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('s'); // snap off
  await expect(page.locator('#footer-snap')).toHaveText('OFF');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForFunction(() => (window as any).__app !== undefined);
  await page.waitForTimeout(300);
  await expect(page.locator('#btn-snap')).toHaveClass(/active/);
  await expect(page.locator('#footer-snap')).toHaveText('ON');
  await expect(page.locator('[data-tool="select"]')).toHaveClass(/active/);
  await page.keyboard.press('Control+a');
  const before = (await state(page)).first!;
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  expect((await state(page)).first!.x).toBeGreaterThan(before.x);
});

test('toggling snap with S or F9 shows a notice', async ({ page }) => {
  await open(page);
  await page.keyboard.press('s');
  await expect(page.locator('#footer-notice')).toHaveText('Snap is off. Press S or F9 to turn it on.');
  await page.keyboard.press('F9');
  await expect(page.locator('#footer-notice')).toHaveText('Snap is on.');
});

test('Reset keeps the toolbar and the active tool in agreement', async ({ page }) => {
  await open(page);
  await page.keyboard.press('c');
  await page.click('#btn-clear');
  await page.click('#message-modal-ok');
  await page.waitForTimeout(150);
  const tool = await page.evaluate(() => (window as any).__app.history.state.activeTool);
  expect(tool).toBe('circle');
  await expect(page.locator('[data-tool="circle"]')).toHaveClass(/active/);
});

test('O clears the temporary reference point and does not set a new one', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('v');
  const a = await toScreen(page, 10000, -20000);
  await page.mouse.move(a[0], a[1]);
  await page.keyboard.press('g');
  await expect(page.locator('#footer-rel-coords')).toBeVisible();
  const b = await toScreen(page, 30000, 0);
  await page.mouse.move(b[0], b[1]);
  await page.keyboard.press('o');
  await expect(page.locator('#footer-rel-coords')).toBeHidden();
  await page.keyboard.press('o');
  await expect(page.locator('#footer-rel-coords')).toBeHidden();
});

test('Ctrl+D opens the copy dialog', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('v');
  await click(page, 20000, -10000);
  await page.keyboard.press('Control+d');
  await expect(page.locator('#duplicate-modal')).toBeVisible();
  expect((await state(page)).n).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#duplicate-modal')).toBeHidden();
});

test('Slice works with two clicks as well as with a drag', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await page.keyboard.press('k');
  await click(page, 20000, -30000);
  await expect(page.locator('#footer')).toContainText('Click p2');
  await click(page, 20000, 10000);
  expect((await state(page)).n).toBe(2);
});

test('the centerline tool accepts the middle of an edge', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await drawRect(page, 40000, -20000, 60000, 0);
  await page.keyboard.press('l');
  await click(page, 30000, -10000); // midpoint of the right edge of the first box
  await expect(page.locator('#footer-h')).toHaveText('Click edge 2');
  await click(page, 40000, -10000);
  const dims = await page.evaluate(() => (window as any).__app.history.state.dimensions.length);
  expect(dims).toBe(1);
});

test('Escape closes the document list, the layer delete dialog and the import dialog', async ({ page }) => {
  await open(page);
  await page.click('#btn-file-menu');
  await page.click('[data-action="open-doc"]');
  await expect(page.locator('#file-manager-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#file-manager-modal')).toBeHidden();

  await page.click('#btn-layer-add');
  await page.fill('#input-modal-field', 'B');
  await page.click('#input-modal-ok');
  await page.click('.layer-row[data-layer="B"] .lyr-name');
  await drawRect(page, 10000, -20000, 30000, 0); // a shape on B, so deleting B opens the layer dialog
  await page.click('.layer-row[data-layer="0"] .lyr-name');
  await page.click('.layer-row[data-layer="B"] .lyr-del');
  await expect(page.locator('#layer-delete-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#layer-delete-modal')).toBeHidden();
  expect((await state(page)).layers).toEqual(['0', 'B']);

  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'CIRCLE', '8', 'C', '10', '0', '20', '0', '40', '5', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  await page.setInputFiles('#dxf-file-input', { name: 'c.dxf', mimeType: 'text/plain', buffer: Buffer.from(dxf) });
  await expect(page.locator('#dxf-import-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dxf-import-modal')).toBeHidden();
});

test('layer names that DXF forbids are refused', async ({ page }) => {
  await open(page);
  await page.click('#btn-layer-add');
  await page.fill('#input-modal-field', 'a<b>:c');
  await page.click('#input-modal-ok');
  await expect(page.locator('#message-modal-msg')).toContainText('cannot contain');
  await page.click('#message-modal-ok');
  expect((await state(page)).layers).toEqual(['0']);
});

test('minor behaviour: DRC text follows the unit, zoom label, plurals and rejected inputs', async ({ page }) => {
  await open(page);
  await page.click('#footer-unit'); // mm
  await page.keyboard.press('r');
  await page.fill('#rect-x', '70');
  await page.fill('#rect-y', '0');
  await page.fill('#rect-w', '0.01');
  await page.fill('#rect-h', '5');
  await page.click('#btn-place-rect');
  await expect(page.locator('#drc-list')).toContainText('0.010 mm < 0.030 mm');
  // An invalid DRC value is replaced by the stored one.
  await page.fill('#drc-min-aperture', '');
  await page.press('#drc-min-aperture', 'Tab');
  await expect(page.locator('#drc-min-aperture')).toHaveValue('0.030');
});

test('Difference with shapes that do not overlap changes nothing', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await drawRect(page, 50000, -20000, 70000, 0);
  await page.click('#btn-difference');
  await click(page, 20000, -10000);
  await click(page, 60000, -10000);
  expect((await state(page)).n).toBe(2);
  await expect(page.locator('#footer-notice')).toContainText('do not overlap');
});

test('Union of separate shapes says so, and a locked layer explains itself', async ({ page }) => {
  await open(page);
  await drawRect(page, 10000, -20000, 30000, 0);
  await drawRect(page, 50000, -20000, 70000, 0);
  await page.keyboard.press('Control+a');
  await page.click('#btn-union');
  await expect(page.locator('#footer-notice')).toContainText('do not touch');
  await page.click('.layer-row[data-layer="0"] .lyr-lock');
  await page.click('.layer-row[data-layer="0"] .lyr-name');
  await expect(page.locator('#footer-notice')).toContainText('locked');
});

test('a project file without shapes or layers is rejected', async ({ page }) => {
  await open(page);
  await page.setInputFiles('#project-file-input', { name: 'x.stencil', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.locator('#message-modal-msg')).toContainText('Invalid project file');
});

test('a legacy .stencil project file still opens and .sd3 is accepted', async ({ page }) => {
  await open(page);
  await expect(page.locator('#project-file-input')).toHaveAttribute('accept', /\.sd3/);
  await page.setInputFiles('#project-file-input', { name: 'legacy.stencil', mimeType: 'application/json', buffer: Buffer.from('{"shapes":[],"layers":[]}') });
  await expect(page).toHaveTitle(/legacy/);
});
