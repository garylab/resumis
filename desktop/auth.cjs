const { app, safeStorage, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const origin = 'https://resumis.com';
const accounts = new Map();
let cancelPending;
function sessionFile(provider) { return path.join(app.getPath('userData'), provider + '-session'); }
async function current(provider) {
  if (!accounts.has(provider)) {
    try { accounts.set(provider, JSON.parse(safeStorage.decryptString(await fs.readFile(sessionFile(provider))))); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Unable to read saved credentials. Disconnect and reconnect.'); }
  }
  return accounts.get(provider);
}
async function persist(provider, account) {
  if (safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    const file = sessionFile(provider);
    await fs.writeFile(file + '.tmp', safeStorage.encryptString(JSON.stringify(account)), { mode: 0o600 });
    await fs.rename(file + '.tmp', file);
  }
  accounts.set(provider, account);
}
async function broker(provider, action, body) {
  const response = await fetch(origin + '/desktop/' + provider + '/' + action, {
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Resumis sign-in service is unavailable.');
  return data;
}
async function connect(provider) {
  await broker(provider, 'status');
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const ticket = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400).end(); return; }
      if (req.method !== 'GET' || req.headers.host !== '127.0.0.1:' + server.address()?.port || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
        res.writeHead(400).end(); return;
      }
      const value = url.searchParams.get('ticket');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' })
        .end(value ? 'Return to Resumis to finish connecting.' : 'Authorization cancelled. Return to Resumis.');
      finish(value, new Error('Authorization cancelled.'));
    });
    function finish(value, error) {
      clearTimeout(timer); cancelPending = undefined; server.close();
      if (value) resolve(value); else reject(error);
    }
    cancelPending = () => finish(null, new Error('Authorization cancelled.'));
    const timer = setTimeout(() => finish(null, new Error('Authorization timed out. Try again.')), 300000);
    server.once('error', error => finish(null, error));
    server.listen(0, '127.0.0.1', () => {
      const url = new URL('/desktop/' + provider + '/start', origin);
      url.search = new URLSearchParams({ port: server.address().port.toString(), state, challenge });
      shell.openExternal(url.href).catch(error => finish(null, error));
    });
  });
  const result = await broker(provider, 'exchange', { ticket, verifier });
  const info = await fetch(provider === 'github' ? 'https://api.github.com/user' : 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)', {
    headers: { Authorization: 'Bearer ' + result.access_token, 'User-Agent': 'Resumis-Desktop' }, signal: AbortSignal.timeout(15000),
  });
  if (!info.ok) throw new Error('Unable to read connected account.');
  const data = await info.json();
  const login = provider === 'github' ? data.login : data.user.emailAddress;
  await persist(provider, { login, token: result.access_token, refresh: result.refresh_token, expires: result.expires_in && Date.now() + result.expires_in * 1000 });
  return login;
}
async function token(provider) {
  const data = await current(provider);
  if (!data) throw new Error('Connect ' + provider + ' first.');
  if (data.expires && Date.now() + 60000 >= data.expires) {
    const result = await broker(provider, 'refresh', { refresh_token: data.refresh });
    await persist(provider, { ...data, token: result.access_token, refresh: result.refresh_token || data.refresh,
      expires: result.expires_in && Date.now() + result.expires_in * 1000 });
  }
  return accounts.get(provider).token;
}
async function disconnect(provider) {
  await fs.rm(sessionFile(provider), { force: true }); accounts.delete(provider);
}
module.exports = { current, token, connect, disconnect, cancel: () => cancelPending?.() };
