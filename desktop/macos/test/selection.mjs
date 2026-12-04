import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import documents from '../documents.cjs';

async function makePaper(file) {
  const pdf = await PDFDocument.create(), page = pdf.addPage([550, 740]);
  const regular = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const italic = await pdf.embedFont(StandardFonts.TimesRomanItalic);
  const line = (x, y, text, font = regular) => page.drawText(text, { x, y, size: 12, font });
  line(40, 700, 'Previous section');
  line(40, 670, 'Selected publications', bold);
  line(40, 645, '•'); line(55, 645, 'A. Author,', bold); line(120, 645, 'First paper on acoustic waves.');
  line(55, 625, 'Proceedings,', italic); line(130, 625, 'June 2022.');
  line(40, 605, '•'); line(55, 605, 'B. Author,', bold); line(120, 605, 'Second paper on energy transport.');
  line(55, 585, 'Annual meeting,', italic); line(150, 585, 'January 2017.');
  line(40, 555, 'REVIEW', bold);
  line(55, 531, 'Unrelated review text below the publications.');
  page.drawText('Vertical chart label', { x: 95, y: 310, font: regular, size: 12, rotate: degrees(90) });
  page.drawText('Diagonal chart label', { x: 270, y: 310, font: regular, size: 12, rotate: degrees(45) });
  await fs.writeFile(file, await pdf.save());
}

export async function checkTextDragging(app, page, fixture, openFile) {
  const file = path.join(fixture, 'Selection proof.pdf');
  await makePaper(file);
  await openFile(app, page, file);
  const reader = page.locator('#rdScroll'), cards = page.locator('#notesList .card');
  let layer = page.locator('#contPages .pg[data-page="1"] .textLayer');
  const box = async (text, index = 0) => {
    const span = layer.locator('span').filter({ hasText: text }).nth(index);
    await span.waitFor();
    const r = await span.boundingBox();
    return { left: r.x, right: r.x + r.width, middle: r.y + r.height / 2, bottom: r.y + r.height };
  };
  async function move(x, y) {
    await page.mouse.move(x, y, { steps: 4 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  const selected = () => page.evaluate(() => window.getSelection().toString().replace(/\s+/g, ' ').trim());
  async function expectFocus(text, offset) {
    const focus = await page.evaluate(() => {
      const s = window.getSelection();
      return [s.focusNode?.textContent, s.focusOffset];
    });
    assert.deepEqual(focus, [text, offset], 'The active end of the drag follows the visible text');
  }

  const date = await box('June'), heading = await box('Selected publications'), bullet = await box('•', 1);
  const scroll = await reader.evaluate(el => el.scrollTop);
  await page.mouse.move(date.left + 0.8, date.middle);
  await page.mouse.down();
  await move(date.right + 24, date.middle);
  assert.equal(await selected(), 'June 2022.');
  await move(date.right + 24, date.bottom + 1);
  await expectFocus('June 2022.', 'June 2022.'.length);
  await move(bullet.left - 8, bullet.middle);
  await expectFocus('•', 0);
  const paper = await layer.boundingBox(), viewport = await reader.boundingBox();
  await move(Math.max(viewport.x + 2, paper.x - 5), bullet.middle);
  await expectFocus('•', 0);
  await move(heading.left - 8, heading.middle);
  await expectFocus('Selected publications', 0);
  const reverseQuote = await selected();
  assert.match(reverseQuote, /^Selected publications.*First paper on acoustic waves\. Proceedings,$/);
  assert.equal(await reader.evaluate(el => el.scrollTop), scroll);
  await page.mouse.up();
  await page.locator('#spHi').waitFor();
  const pop = await page.locator('#selPop').boundingBox();
  assert.ok(Math.abs(pop.y - heading.bottom - 8) < 8, 'The popover opens at the released end of a backward drag');
  await page.locator('#spHi').click();
  await cards.first().waitFor();

  // A highlighter drag can also start in the white indent and end past a short line.
  await page.locator('#btnContinuous').click();
  layer = page.locator('#pageWrap .textLayer');
  await page.locator('#toolHi').click();
  const journal = await box('Annual meeting'), january = await box('January');
  await page.mouse.move(journal.left - 7, journal.middle);
  await page.mouse.down();
  await move(january.right + 25, january.middle);
  assert.equal(await selected(), 'Annual meeting, January 2017.');
  await page.waitForTimeout(450); // Let the existing selectionchange debounce fire with the button held.
  assert.equal(await cards.count(), 1);
  assert.equal(await selected(), 'Annual meeting, January 2017.');
  await page.mouse.up();
  await cards.nth(1).waitFor();
  const notice = page.locator('#toasts .toast').filter({ hasText: 'Highlighted' }).last();
  await notice.waitFor();
  assert.ok(await notice.evaluate(el => {
    const b = el.getBoundingClientRect();
    return !document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('#toasts');
  }), 'A status notification intercepted the next drag');
  await page.locator('#btnSavePdf').dispatchEvent('click');
  await page.locator('#toasts .toast').filter({ hasText: 'Saved Selection proof.pdf' }).waitFor();
  const saved = await documents.readDocument(await fs.readFile(file));
  assert.deepEqual(saved.annotations.map(a => a.selected_text.replace(/\s+/g, ' ').trim()).sort(),
    ['Annual meeting, January 2017.', reverseQuote].sort());
  const layerBox = await layer.boundingBox();
  const y = (january.middle - layerBox.y) / layerBox.height;
  const highlight = saved.annotations.find(a => a.selected_text.includes('January'));
  assert.ok(highlight.rects.length > 0 && highlight.rects.every(r => r.y <= y && y <= r.y + r.h),
    'Every saved highlight rectangle is on the selected line');

  await page.locator('#toolCursor').click();
  await layer.getByText('REVIEW', { exact: true }).dblclick();
  assert.equal(await selected(), 'REVIEW');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c');
  assert.equal((await app.evaluate(({ clipboard }) => clipboard.readText())).trim(), 'REVIEW');
  for (const label of ['Vertical chart label', 'Diagonal chart label']) {
    const run = layer.getByText(label, { exact: true });
    await run.scrollIntoViewIfNeeded();
    const [start, end] = await run.evaluate(el => {
      const node = el.firstChild, range = document.createRange();
      return [0, node.length].map(offset => {
        range.setStart(node, offset); range.collapse(true);
        const r = range.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
    });
    const dx = end[0] - start[0], dy = end[1] - start[1], length = Math.hypot(dx, dy);
    const ux = dx / length, uy = dy / length;
    await page.mouse.move(start[0] + ux, start[1] + uy);
    await page.mouse.down();
    await move(end[0] + 12 * ux, end[1] + 12 * uy);
    await page.mouse.up();
    assert.equal(await selected(), label);
  }
  console.log('Real PDF drags, rotated labels, backward popover, saved geometry and native word copy passed.');
}
