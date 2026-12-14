import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { packager } from '@electron/packager';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const { devDependencies } = JSON.parse(await fs.readFile(path.join(desktop, 'package.json'), 'utf8'));
const arch = process.argv[2] || (process.platform === 'darwin' ? process.arch : 'arm64');
if (!['arm64', 'x64'].includes(arch)) throw new Error('Choose arm64 or x64.');

// GitHub Actions sets APPLE_API_KEY_PATH after loading the Developer ID certificate (pairedx-mac.yml).
// Then the app is signed with the hardened runtime and Electron's default entitlements, notarized by
// Apple and stapled. Without it, as on a developer's Mac, the app is signed ad hoc below.
const developerId = Boolean(process.env.APPLE_API_KEY_PATH);
const signing = developerId ? {
  osxSign: { identity: 'Developer ID Application', continueOnError: false },
  osxNotarize: {
    appleApiKey: process.env.APPLE_API_KEY_PATH,
    appleApiKeyId: process.env.APPLE_API_KEY_ID,
    appleApiIssuer: process.env.APPLE_API_ISSUER,
  },
} : {};
const [output] = await packager({
  name: 'PairedX', appBundleId: 'com.pairedx.reader', dir: path.join(desktop, 'dist/app'),
  out: path.join(desktop, 'dist'), platform: 'darwin', arch, icon: path.join(desktop, 'icon.icns'),
  electronVersion: devDependencies.electron, asar: true, prune: false, overwrite: true,
  extendInfo: { NSHighResolutionCapable: true, CFBundleDocumentTypes: [{
    CFBundleTypeName: 'PDF document', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['com.adobe.pdf'], CFBundleTypeExtensions: ['pdf'],
  }] },
  ...signing,
});
if (process.platform === 'darwin') {
  const app = path.join(output, 'PairedX.app');
  // Ad-hoc signing is sufficient for local development and the packaged-app tests.
  if (!developerId) execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, path.join(desktop, 'dist', 'PairedX-mac-' + arch + '.zip')]);
}
console.log(output);
