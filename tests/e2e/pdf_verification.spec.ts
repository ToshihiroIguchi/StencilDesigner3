import { test, expect } from '@playwright/test';
import * as fs from 'fs';

test('verify PDF export with annotations, date-time, and Japanese text', async ({ page }) => {
  page.on('console', msg => {
    console.log(`[Browser Console] [${msg.type()}]: ${msg.text()}`);
  });
  page.on('pageerror', err => {
    console.error(`[Browser PageError]: ${err.message}\nStack:\n${err.stack}`);
  });

  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);

  // 1. Rename document to a Japanese (CJK) name
  const docLabel = page.locator('#doc-name-label');
  await docLabel.click();
  const docInput = page.locator('.doc-name-input');
  await docInput.fill('\u65E5\u672C\u8A9E\u56F3\u9762\u8A2D\u8A08');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);

  // 2. Draw a quick box to have some shape
  await page.keyboard.press('r'); // Box tool
  const canvas = page.locator('#main-canvas');
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 400, box.y + 350);
    await page.mouse.up();
    await page.waitForTimeout(300);
  }

  // 3. Add a Japanese (CJK) text annotation
  await page.keyboard.press('n'); // Annotation / Note tool
  if (box) {
    // Click at some spot on the canvas to open the annotation input
    await page.mouse.click(box.x + 200, box.y + 400);
    await page.waitForTimeout(300);
    
    const input = page.locator('#annotation-input');
    await expect(input).toBeVisible();
    await input.fill('\u65E5\u672C\u8A9E\u6CE8\u8A18\u30C6\u30B9\u30C8\n\u6539\u884C\u3042\u308A');
    await page.keyboard.press('Control+Enter'); // commit the note
    await page.waitForTimeout(300);
  }

  // Deselect / Fit content
  await page.keyboard.press('Home');
  await page.waitForTimeout(300);

  // Take a screenshot of the app so we can see the CJK text in the browser
  await page.screenshot({ path: 'verify_pdf_ui_cjk.png' });

  // 4. Open File Menu and export to PDF
  await page.click('#btn-file-menu'); // Open file menu
  await page.waitForTimeout(200);

  await page.click('.file-menu-item[data-action="export-pdf"]');
  await expect(page.locator('#pdf-modal')).toBeVisible();
  await expect(page.locator('#pdf-modal-negative')).toBeHidden();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#pdf-modal-ok')
  ]);

  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();

  // Read the downloaded PDF file header
  const buffer = fs.readFileSync(downloadPath!);
  const header = buffer.toString('utf8', 0, 5);
  expect(header).toBe('%PDF-');
  
  // 5. The 1:1 artwork output on A3 downloads under its own name
  await page.click('#btn-file-menu');
  await page.click('.file-menu-item[data-action="export-pdf"]');
  await page.selectOption('#pdf-modal-type', 'artwork');
  await page.selectOption('#pdf-modal-paper', 'a3');
  await expect(page.locator('#pdf-modal-color')).toBeHidden();
  await page.check('#pdf-modal-negative');
  const [artwork] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#pdf-modal-ok')
  ]);
  expect(artwork.suggestedFilename()).toMatch(/-artwork\.pdf$/);
  expect(fs.readFileSync((await artwork.path())!).toString('utf8', 0, 5)).toBe('%PDF-');

  // 6. The dialog remembers the last choices and can be cancelled
  await page.click('#btn-file-menu');
  await page.click('.file-menu-item[data-action="export-pdf"]');
  await expect(page.locator('#pdf-modal-type')).toHaveValue('artwork');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pdf-modal')).toBeHidden();
});

test('PDF export reports a message when the exporter chunk cannot be loaded', async ({ page }) => {
  // Simulates a redeploy or network failure: the lazily loaded exporter chunk is unavailable.
  await page.route(/\/assets\/exporter-[^/]*\.js$/, (route) => route.abort());
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  await page.keyboard.press('r');
  const box = await page.locator('#main-canvas').boundingBox();
  if (!box) throw new Error('canvas not found');
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 350);
  await page.mouse.up();

  await page.click('#btn-file-menu');
  await page.click('.file-menu-item[data-action="export-pdf"]');
  await page.selectOption('#pdf-modal-type', 'review');
  await page.click('#pdf-modal-ok');
  await expect(page.locator('#message-modal-title')).toHaveText('Export PDF');
  await expect(page.locator('#message-modal-msg')).toContainText('could not be created');
});
