const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { readProject, writeProject } = require('./project.cjs');

const auth = require('./auth.cjs');
const drive = require('./drive.cjs');
const github = require('./account.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'resumis', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const home = 'resumis://app/index.html';
let win, location, printing, busy, dirty;
const safeName = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim().slice(0, 100) || 'Resume';
function discard() {
  return !dirty || dialog.showMessageBoxSync(win, { type: 'question', message: 'Discard unsaved changes?',
    buttons: ['Keep editing', 'Discard'], cancelId: 0, defaultId: 0 }) === 1;
}
function trusted(event) {
  return event.sender === win?.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === home;
}
function handle(channel, action) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event) || busy) throw new Error('Another operation is in progress.');
    busy = true;
    try { return await action(...args); } finally { busy = false; }
  });
}
ipcMain.on('project-dirty', (event, value) => { if (trusted(event)) dirty = Boolean(value); });
const registry = () => path.join(app.getPath('userData'), 'resumes.json');
async function recent() {
  try { return JSON.parse(await fs.readFile(registry(), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}
function label(target) {
  if (target.provider === 'local') return target.folder;
  if (target.provider === 'google') return 'Google Drive · ' + target.account;
  return 'GitHub · ' + target.repo + ' (' + target.branch + ') / ' + target.folder;
}
function identity(target) {
  return JSON.stringify([target.provider, target.account, target.folder, target.repo, target.branch, target.id]);
}
function fromItem(item) { return item.target || { provider: 'local', folder: item.folder }; }
async function remember(target, name) {
  location = target;
  const items = (await recent()).filter(item => identity(fromItem(item)) !== identity(target));
  await fs.writeFile(registry() + '.tmp', JSON.stringify([{ target, name }, ...items]));
  await fs.rename(registry() + '.tmp', registry());
}
async function accountFor(provider) {
  if (!['github','google'].includes(provider)) throw new Error('Unknown account provider.');
  return (await auth.current(provider))?.login;
}
async function openTarget(target) {
  if (!discard()) return;
  let project;
  if (target.provider === 'local') project = await readProject(target.folder);
  else {
    if (!target.account || await accountFor(target.provider) !== target.account) throw new Error('Connect the account ' + target.account + ' to open this resume.');
    ({ project, target } = await (target.provider === 'github' ? github : drive).open(target));
  }
  await remember(target, project.name);
  return project;
}
handle('library', async () => ({
  recent: (await recent()).map(item => ({ key: identity(fromItem(item)), name: item.name, folder: label(fromItem(item)), provider: fromItem(item).provider })),
  templates: require('./templates.json').map(t => t.name),
}));
handle('library-open', async key => {
  const item = (await recent()).find(item => identity(fromItem(item)) === key);
  if (!item) throw new Error('Unknown project');
  return openTarget(fromItem(item));
});
handle('library-new', name => {
  const project = require('./templates.json').find(item => item.name === name);
  if (project && discard()) { location = undefined; return project; }
});
handle('account-status', accountFor);
handle('account-connect', async provider => { await accountFor(provider); return auth.connect(provider); });
handle('account-disconnect', async provider => {
  if (!['github','google'].includes(provider)) throw new Error('Unknown account provider.');
  await auth.disconnect(provider);
});
ipcMain.on('account-cancel', event => { if (trusted(event)) auth.cancel(); });
handle('github-repos', github.repositories);
handle('github-branches', github.branches);
handle('github-folders', github.folders);
handle('drive-files', drive.list);
handle('cloud-open', async (provider, options) => {
  const account = await accountFor(provider);
  return openTarget(provider === 'google' ? { provider, account, id: options.id } :
    { provider, account, repo: options.repo, branch: options.branch, folder: options.folder });
});
handle('project-open', async () => {
  const choice = await dialog.showOpenDialog(win, { title: 'Open resume folder', properties: ['openDirectory'] });
  if (!choice.canceled) return openTarget({ provider: 'local', folder: choice.filePaths[0] });
});
handle('project-location', () => location && { provider: location.provider, label: label(location) });
handle('project-save', async (project, choice) => {
  let target = location;
  if (choice) {
    const { provider } = choice;
    if (provider === 'local') target = { provider };
    else {
      const account = await accountFor(provider);
      if (!account) throw new Error('Connect your account first.');
      target = provider === 'github' ? { provider, account, repo: choice.repo, branch: choice.branch, folder: project.name } : { provider, account };
    }
  }
  if (!target) throw new Error('Choose a save location.');
  if (target.provider === 'local') {
    const create = !target.folder;
    if (create) {
      const selected = await dialog.showSaveDialog(win, { title: 'Create resume folder', defaultPath: path.join(app.getPath('documents'), safeName(project.name)) });
      if (selected.canceled) return;
      await fs.mkdir(selected.filePath);
      target = { ...target, folder: selected.filePath };
    }
    try { await writeProject(target.folder, project); }
    catch (error) { if (create) await fs.rmdir(target.folder).catch(() => {}); throw error; }
  } else {
    if (await accountFor(target.provider) !== target.account) throw new Error('Reconnect ' + target.account + ' to save.');
    target = await (target.provider === 'google' ? drive : github).save(target, project);
  }
  await remember(target, project.name);
  return label(target);
});
handle('project-pdf', async (html, name, paper) => {
  const choice = await dialog.showSaveDialog(win, { defaultPath: safeName(name) + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (choice.canceled) return;
  printing = '<!doctype html>' + html;
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await page.loadURL('resumis://app/print');
    await page.webContents.executeJavaScript('Promise.all([document.fonts.ready, ...Array.from(document.images, img => img.decode().catch(() => {}))]).then(() => true)');
    const pdf = await page.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize: paper === 'Letter' ? 'Letter' : 'A4' });
    await fs.writeFile(choice.filePath, pdf);
    return true;
  } finally { printing = null; page.destroy(); }
});

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
if (app.hasSingleInstanceLock()) app.whenReady().then(async () => {
  protocol.handle('resumis', async request => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response(null, { status: 404 });
    if (url.pathname === '/print' && printing) return new Response(printing, { headers: {
      'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:;",
    } });
    const name = decodeURIComponent(url.pathname);
    if (name !== '/index.html' && !name.startsWith('/static/')) return new Response(null, { status: 404 });
    const file = path.resolve(__dirname, '.' + name);
    if (!file.startsWith(__dirname + path.sep) || name.includes('..') || name.includes('\\')) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
    (_, callback) => callback({ cancel: true }));
  session.defaultSession.setPermissionRequestHandler((_, __, callback) => callback(false));
  win = new BrowserWindow({ width: 1400, height: 900, autoHideMenuBar: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'New from template', submenu: require('./templates.json').map(template => ({
        label: template.name, click() {
          if (busy || !discard()) return;
          location = undefined;
          win.webContents.send('project-loaded', template);
        },
      })) }, { role: 'quit' },
    ] }, { role: 'editMenu' },
  ]));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-frame-navigate', event => event.preventDefault());
  win.on('close', event => { if (busy || !discard()) event.preventDefault(); });
  await win.loadURL(home);
});
app.on('window-all-closed', () => app.quit());
