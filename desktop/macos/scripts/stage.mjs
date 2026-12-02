import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const repo = path.resolve(desktop, '../..');
const stage = path.join(desktop, 'dist/app');
const web = path.join(stage, 'web');
const deps = path.join(desktop, 'node_modules');
await fs.rm(stage, { recursive: true, force: true });
await fs.mkdir(web, { recursive: true });
const pkg = JSON.parse(await fs.readFile(path.join(desktop, 'package.json'), 'utf8'));
// Pushes to main are published as release mac-build-<run number>; the updater compares against it.
const officialBuild = process.env.GITHUB_REPOSITORY === 'trojanuary/pair' && process.env.GITHUB_REF === 'refs/heads/main' && process.env.GITHUB_EVENT_NAME === 'push';
await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify({
  name: pkg.name, productName: pkg.productName, version: pkg.version, main: pkg.main, license: pkg.license,
  build: officialBuild ? { number: Number(process.env.GITHUB_RUN_NUMBER) } : null,
}));
await build({ entryPoints: [path.join(desktop, 'main.cjs')], outfile: path.join(stage, 'main.cjs'),
  bundle: true, platform: 'node', format: 'cjs', external: ['electron'], legalComments: 'eof' });
await fs.copyFile(path.join(desktop, 'preload.cjs'), path.join(stage, 'preload.cjs'));
await fs.copyFile(path.join(desktop, 'reader.js'), path.join(web, 'desktop-reader.js'));
for (const item of ['app.html', 'src', 'assets', 'vendor']) await fs.cp(path.join(repo, item), path.join(web, item), { recursive: true });
let html = await fs.readFile(path.join(web, 'app.html'), 'utf8');
html = html.replace(/<link rel="preconnect"[^>]*>\s*/g, '')
  .replace(/<script>window\.va=[\s\S]*?<\/script>\s*/g, '')
  .replace(/<script defer src="\/_vercel\/insights\/script\.js"><\/script>/g, '')
  .replace('<script src="/src/app.js">', '<script src="/desktop-reader.js"></script>\n<script src="/src/app.js">');
await fs.writeFile(path.join(web, 'index.html'), html);
const ocr = path.join(web, 'offline/ocr');
await fs.mkdir(ocr, { recursive: true });
for (const file of ['tesseract.min.js', 'worker.min.js', 'tesseract.min.js.LICENSE.txt', 'worker.min.js.LICENSE.txt']) {
  await fs.copyFile(path.join(deps, 'tesseract.js/dist', file), path.join(ocr, file));
}
for (const file of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js']) {
  await fs.copyFile(path.join(deps, 'tesseract.js-core', file), path.join(ocr, file));
}
await fs.copyFile(path.join(deps, '@tesseract.js-data/eng/4.0.0/eng.traineddata.gz'), path.join(ocr, 'eng.traineddata.gz'));
const math = path.join(web, 'offline/mathjax');
await fs.mkdir(math, { recursive: true });
for (const file of ['tex-svg.js', 'input/tex/extensions', 'output/svg/fonts']) {
  await fs.cp(path.join(deps, 'mathjax/es5', file), path.join(math, file), { recursive: true });
}
const licenses = path.join(stage, 'licenses');
await fs.mkdir(licenses, { recursive: true });
for (const file of ['LICENSE', 'NOTICE']) await fs.copyFile(path.join(repo, file), path.join(licenses, file));
for (const file of ['pdf-lib/LICENSE.md', 'mathjax/LICENSE', 'tesseract.js/LICENSE.md', 'tesseract.js-core/LICENSE',
  '@tesseract.js-data/eng/README.md', '@pdf-lib/standard-fonts/LICENSE.md', '@pdf-lib/upng/LICENSE',
  'pako/LICENSE', 'tslib/LICENSE.txt']) {
  await fs.copyFile(path.join(deps, file), path.join(licenses, file.replaceAll('/', '-')));
}
