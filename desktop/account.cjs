const { app, safeStorage, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { clientId } = require('./oauth.json');
const file = () => path.join(app.getPath('userData'), 'github-session');
let account, pending;

async function oauth(endpoint, params) {
  const result = await fetch('https://github.com/login/' + endpoint, {
    method: 'POST', headers: { Accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, ...params }), signal: AbortSignal.timeout(15000),
  });
  const data = await result.json();
  if (data.error === 'device_flow_disabled') throw new Error('The Resumis OAuth app owner must enable Device Flow on GitHub.');
  return data;
}
function secure() {
  return safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
}
async function current() {
  if (account === undefined) {
    try { account = JSON.parse(safeStorage.decryptString(await fs.readFile(file()))); }
    catch (err) { if (err.code !== 'ENOENT') throw new Error('Cannot read the saved GitHub account. Disconnect and reconnect.'); account = null; }
  }
  return account;
}
async function persist(data) {
  if (secure()) {
    await fs.writeFile(file() + '.tmp', safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600 });
    await fs.rename(file() + '.tmp', file());
  }
  account = data;
}
async function disconnect() {
  await fs.rm(file(), { force: true });
  account = null;
  pending = null;
}
async function start() {
  const data = await oauth('device/code', { scope: 'repo' });
  if (!data.device_code || !data.user_code) throw new Error(data.error_description || 'Unable to start GitHub authorization.');
  const interval = Math.max(5, Number(data.interval) || 5) * 1000;
  pending = { code: data.device_code, interval, next: Date.now() + interval, end: Date.now() + data.expires_in * 1000 };
  await shell.openExternal('https://github.com/login/device');
  return { code: data.user_code, delay: interval };
}
async function poll() {
  if (!pending || Date.now() >= pending.end) { pending = null; throw new Error('Authorization expired. Connect again.'); }
  if (Date.now() < pending.next) return { delay: pending.next - Date.now() };
  const data = await oauth('oauth/access_token', { device_code: pending.code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  if (['authorization_pending','slow_down'].includes(data.error)) {
    if (data.error === 'slow_down') pending.interval += 5000;
    pending.next = Date.now() + pending.interval;
    return { delay: pending.interval };
  }
  pending = null;
  if (!data.access_token) throw new Error(data.error_description || 'Authorization failed.');
  const user = await api('/user', data.access_token);
  await persist({ token: data.access_token, login: user.login, refresh: data.refresh_token, expires: data.expires_in && Date.now() + data.expires_in * 1000 });
  return { login: user.login };
}
async function api(route, token) {
  const response = await fetch('https://api.github.com' + route, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'Resumis-Desktop' },
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 409 && route.includes('/git/trees/')) return { tree: [] };
  if (!response.ok) throw new Error(response.status === 401 ? 'GitHub authorization expired. Disconnect and reconnect.' : 'GitHub: ' + (await response.json()).message);
  return response.json();
}
async function request(route) {
  const data = await current();
  if (!data) throw new Error('Connect GitHub first.');
  if (data.expires && Date.now() + 60000 >= data.expires && data.refresh) {
    const updated = await oauth('oauth/access_token', { grant_type: 'refresh_token', refresh_token: data.refresh });
    if (!updated.access_token) throw new Error('GitHub authorization expired. Disconnect and reconnect.');
    await persist({ ...data, token: updated.access_token, refresh: updated.refresh_token, expires: Date.now() + updated.expires_in * 1000 });
  }
  return api(route, account.token);
}
async function repositories() {
  const repos = [];
  for (let page = 1; ; page++) {
    const batch = await request('/user/repos?sort=pushed&per_page=100&page=' + page);
    repos.push(...batch.map(repo => ({ name: repo.full_name, branch: repo.default_branch })));
    if (batch.length < 100) return repos;
  }
}
function repoPath(repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(part => ['.', '..'].includes(part))) throw new Error('Invalid repository');
  return '/repos/' + repo;
}
async function folders(repo, branch) {
  const tree = await request(repoPath(repo) + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1');
  if (tree.truncated) throw new Error('Repository is too large to list all resumes.');
  const files = new Map(tree.tree.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]));
  return [...files.keys()].filter(file => /^[^/]+\/resume\.md$/.test(file) && files.has(file.replace(/resume\.md$/, 'style.css')))
    .map(file => {
      const name = file.split('/')[0];
      return { name, content: files.get(file), style: files.get(name + '/style.css'), photo: files.get(name + '/photo.jpg') };
    });
}
async function importProject(repo, folder) {
  const read = async sha => {
    if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('Invalid GitHub file reference.');
    const data = await request(repoPath(repo) + '/git/blobs/' + sha);
    if (data.encoding !== 'base64') throw new Error('GitHub did not return file contents.');
    return Buffer.from(data.content, 'base64');
  };
  const [content, style, photo] = await Promise.all([read(folder.content), read(folder.style), folder.photo ? read(folder.photo) : null]);
  return { name: folder.name, content: content.toString(), style: style.toString(), photo: photo ? 'data:image/jpeg;base64,' + photo.toString('base64') : '' };
}
module.exports = { current, disconnect, start, poll, cancel: () => { pending = null; }, repositories, folders, importProject };
