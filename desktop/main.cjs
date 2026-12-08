const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { readProject, writeProject } = require('./project.cjs');

const github = require('./account.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'resumis', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const home = 'resumis://app/index.html';
let win, directory, printing, busy, dirty;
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
async function remember(folder, name) {
  const items = (await recent()).filter(item => item.folder !== folder);
  await fs.writeFile(registry() + '.tmp', JSON.stringify([{ folder, name }, ...items]));
  await fs.rename(registry() + '.tmp', registry());
}
async function openFolder(folder) {
  const project = await readProject(folder);
  await remember(folder, project.name);
  directory = folder;
  return project;
}
handle('library', async () => ({ recent: await recent(), templates: require('./templates.json').map(t => t.name) }));
handle('library-open', async folder => {
  if (!(await recent()).some(item => item.folder === folder)) throw new Error('Unknown project');
  if (discard()) return openFolder(folder);
});
handle('library-new', name => {
  const project = require('./templates.json').find(item => item.name === name);
  if (project && discard()) { directory = undefined; return project; }
});
handle('github-status', async () => (await github.current())?.login);
handle('github-start', github.start);
handle('github-poll', github.poll);
handle('github-cancel', github.cancel);
handle('github-disconnect', github.disconnect);
handle('github-repos', github.repositories);
handle('github-folders', github.folders);
handle('github-import', async (...args) => {
  if (!discard()) return;
  const project = await github.importProject(...args);
  directory = undefined;
  return project;
});
handle('project-open', async () => {
  if (!discard()) return;
  const choice = await dialog.showOpenDialog(win, { title: 'Open resume folder', properties: ['openDirectory'] });
  if (choice.canceled) return;
  return openFolder(choice.filePaths[0]);
});
handle('project-save', async project => {
  let dest = directory;
  if (!dest) {
    const choice = await dialog.showSaveDialog(win, { title: 'Create resume folder', defaultPath: path.join(app.getPath('documents'), safeName(project.name)) });
    if (choice.canceled) return;
    dest = choice.filePath;
    await fs.mkdir(dest);
  }
  try {
    await writeProject(dest, project);
  } catch (error) {
    if (!directory) await fs.rmdir(dest).catch(() => {});
    throw error;
  }
  directory = dest;
  await remember(dest, project.name);
  return dest;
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
          directory = undefined;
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
