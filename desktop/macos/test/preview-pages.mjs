import fs from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import documents from '../documents.cjs';

// A paper can open on its unannotated first page in the outline sidebar. Exercise
// that layout without putting a reader's paper or private comments in the build.
const pdf = await PDFDocument.create();
const pages = Array.from({ length: 8 }, (_, i) => {
  const page = pdf.addPage([500, 700]);
  page.drawText('Preview test page ' + (i + 1), { x: 45, y: 645, size: 12 });
  return page;
});
const outline = pdf.context.obj({ Type: 'Outlines' });
const outlineRef = pdf.context.register(outline);
const entry = pdf.context.register(pdf.context.obj({
  Title: PDFString.of('Introduction'), Parent: outlineRef, Dest: [pages[0].ref, 'Fit'],
}));
outline.set(PDFName.of('First'), entry);
outline.set(PDFName.of('Last'), entry);
outline.set(PDFName.of('Count'), pdf.context.obj(1));
pdf.catalog.set(PDFName.of('Outlines'), outlineRef);
pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.obj([pages[0].ref, 'FitH', 700]));

function fragments(count, top) {
  return Array.from({ length: count }, (_, i) => ({
    x: 0.09 + (i % 8) * 0.09, y: top + Math.floor(i / 8) * 0.02, w: 0.08, h: 0.017,
  }));
}
const notes = [
  { id: 'figure', page: 5, source_type: 'screenshot', rects: [{ x: 0.1, y: 0.15, w: 0.5, h: 0.18 }],
    messages: [{ actor: 'you', text: 'Figure discussion' }, { actor: 'ai', text: 'Figure reply' }] },
  { id: 'word', page: 5, source_type: 'text', rects: fragments(1, 0.41), selected_text: 'Short highlight' },
  { id: 'passage', page: 5, source_type: 'text', rects: fragments(25, 0.54), selected_text: 'First passage' },
  { id: 'later', page: 8, source_type: 'text', rects: fragments(72, 0.46), selected_text: 'Later passage',
    messages: [{ actor: 'you', text: 'Later discussion' }, { actor: 'ai', text: 'Later reply' }] },
];
const input = await pdf.save();
await fs.mkdir('dist/proof', { recursive: true });
await fs.writeFile('dist/proof/Later pages.pdf', await documents.writeDocument(input, documents.digest(input), notes));
