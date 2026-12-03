// The PairedX note format lives in src/pdf-notes.js, shared with the website.
const { createHash } = require('node:crypto');
const createPdfNotes = require('../../src/pdf-notes.js');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
module.exports = { ...createPdfNotes(require('pdf-lib')), digest };
