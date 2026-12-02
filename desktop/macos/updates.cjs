const repo = 'trojanuary/pair';
const api = 'https://api.github.com/repos/' + repo + '/actions';
const positive = value => Number.isSafeInteger(value) && value > 0;

async function latestBuild(fetch, installed, arch) {
  async function get(path) {
    const response = await fetch(api + path, {
      headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit',
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '.');
    return response.json();
  }
  const { workflow_runs } = await get('/workflows/pairedx-mac.yml/runs?branch=mac-app&event=push&status=success&per_page=10');
  for (const run of workflow_runs) {
    if (run.head_repository?.full_name !== repo || run.head_branch !== 'mac-app' || run.event !== 'push' ||
        !positive(run.id) || !positive(run.run_number)) continue;
    if (installed && (run.run_number < installed.number ||
        (run.run_number === installed.number && run.run_attempt <= installed.attempt))) return { current: true };
    const { artifacts } = await get('/runs/' + run.id + '/artifacts');
    const zip = artifacts.find(a => a.name === 'PairedX-mac-' + arch && !a.expired && positive(a.id));
    if (zip) return { number: run.run_number, url: 'https://github.com/' + repo + '/actions/runs/' + run.id + '/artifacts/' + zip.id };
  }
  return {};
}

async function checkForUpdates(fetch, installed, arch, dialog, shell) {
  let options, download;
  try {
    const build = await latestBuild(fetch, installed, arch);
    if (build.url) {
      download = build.url;
      options = { message: 'PairedX build ' + build.number + ' is available.', detail: 'Download the Mac app from GitHub Actions. GitHub requires sign-in to download a test build.',
        buttons: ['Download from GitHub', 'Later'], cancelId: 1 };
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
