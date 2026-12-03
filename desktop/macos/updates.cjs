const repo = 'trojanuary/pair';
// The main-branch workflow publishes each tested Mac build as a GitHub release tagged mac-build-<number>.
const releaseTag = /^mac-build-([1-9][0-9]*)$/;

async function latestBuild(fetch, installed, arch) {
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases?per_page=30', {
    headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit',
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '.');
  const builds = (await response.json())
    .filter(release => !release.draft && !release.prerelease && releaseTag.test(release.tag_name))
    .map(release => ({ number: Number(releaseTag.exec(release.tag_name)[1]), release }))
    .sort((a, b) => b.number - a.number);
  for (const { number, release } of builds) {
    if (installed && number <= installed.number) return { current: true };
    // Newer releases have a DMG installer; older ones only the ZIP.
    const name = ['.dmg', '.zip'].map(type => 'PairedX-mac-' + arch + type).find(file => release.assets?.some(asset => asset.name === file));
    // Build the link from the validated tag instead of trusting a URL from the response.
    if (name) {
      return { number, url: 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/' + name };
    }
  }
  return {};
}

async function checkForUpdates(fetch, installed, arch, dialog, shell) {
  let options, download;
  try {
    const build = await latestBuild(fetch, installed, arch);
    if (build.url) {
      download = build.url;
      options = { message: 'PairedX build ' + build.number + ' is available.',
        detail: 'Download it, open it, and move the new PairedX to Applications to replace this one. macOS asks you to confirm the first launch in System Settings → Privacy & Security.',
        buttons: ['Download', 'Later'], cancelId: 1 };
    } else {
      options = { message: build.current ? 'PairedX is up to date.' : 'There is no downloadable build for this Mac yet.' };
    }
  } catch {
    options = { message: 'Could not check for updates.', detail: 'Check your internet connection and try again later.' };
  }
  const result = await dialog.showMessageBox({ type: 'info', title: 'PairedX Updates', ...options });
  if (download && result.response === 0) await shell.openExternal(download);
}

module.exports = { latestBuild, checkForUpdates };
