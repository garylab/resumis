import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';

const root = await mkdtemp(path.join(os.tmpdir(), 'resumis-test-'));
const folder = path.join(root, 'Local resume');
const pdf = path.join(root, 'export.pdf');
const app = await _electron.launch({ executablePath: process.env.RESUMIS_EXECUTABLE,
  args: [...(process.env.RESUMIS_EXECUTABLE ? [] : ['dist/desktop']), '--user-data-dir=' + path.join(root, 'profile')] });
try {
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'New resume' }).click();
  await page.frameLocator('#preview').locator('h1').waitFor();
  for (const name of ['Markdown', 'Settings']) {
    const toggle = page.getByRole('button', { name, exact: true });
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
  }
  await app.evaluate(({ dialog }, { folder, pdf }) => {
    dialog.showSaveDialog = async (_, options) => ({ filePath: options.filters ? pdf : folder });
    dialog.showOpenDialog = async () => ({ filePaths: [folder] });
    dialog.showMessageBoxSync = () => 1;
  }, { folder, pdf });
  const change = text => page.locator('.CodeMirror').first().evaluate((el, value) => el.CodeMirror.setValue(value), text);
  await change('# Local resume\n\n' + 'A paragraph of sample experience.\n\n'.repeat(90));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Local folder…' }).click();
  await page.getByText('Saved to ' + folder, { exact: true }).waitFor();
  assert.match(await readFile(path.join(folder, 'resume.md'), 'utf8'), /^# Local resume/);
  await change('# Unsaved edit');
  await page.getByRole('button', { name: 'My resumes' }).click();
  await page.getByRole('button', { name: new RegExp(' · ') }).click();
  await page.frameLocator('#preview').getByRole('heading', { name: 'Local resume' }).waitFor();
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await page.getByText('PDF exported.', { exact: true }).waitFor();
  const data = (await readFile(pdf)).toString('latin1');
  assert.ok(data.startsWith('%PDF-'));
  assert.ok((data.match(/\/Type \/Page\b/g) || []).length >= 2);
  await app.evaluate(({ shell }) => {
    const realFetch = globalThis.fetch;
    shell.openExternal = async address => {
      const start = new URL(address);
      if (start.origin !== 'https://resumis.com') throw new Error('Unexpected sign-in broker');
      const callback = new URL('http://127.0.0.1:' + start.searchParams.get('port') + '/callback');
      callback.search = new URLSearchParams({ state: start.searchParams.get('state'), ticket: 'example' });
      await realFetch(callback);
    };
    let driveDoc, version = 0, tree, folder;
    const fileSha = 'a'.repeat(40);
    globalThis.fetch = async (address, options = {}) => {
      const url = new URL(address), route = url.pathname, method = options.method || 'GET';
      let data;
      if (url.host === 'resumis.com' && route.endsWith('/status')) data = { ready: true };
      else if (url.host === 'resumis.com' && route.endsWith('/exchange')) data = { access_token: 'example' };
      else if (route === '/user') data = { login: 'tester' };
      else if (route === '/user/repos') data = [{ full_name: 'tester/resumes', default_branch: 'main' }];
      else if (route.endsWith('/branches')) data = [{ name: 'main' }];
      else if (route.endsWith('/commits/main')) data = { sha: 'head', commit: { tree: { sha: 'root' } } };
      else if (route.endsWith('/git/trees/root')) data = { tree: folder ? [{ path: folder, sha: 'saved', type: 'tree' }] : [] };
      else if (route.endsWith('/git/trees/saved')) data = { tree: tree.map((item,i) => ({ ...item, sha: fileSha.slice(1) + i })) };
      else if (route.includes('/git/blobs/')) data = { encoding: 'base64', content: Buffer.from(tree[Number(route.at(-1))].content).toString('base64') };
      else if (route.endsWith('/git/trees') && method === 'POST') {
        const input = JSON.parse(options.body);
        if (input.tree[0].type === 'blob') { tree = input.tree; data = { sha: 'saved' }; }
        else { folder = input.tree[0].path; data = { sha: 'root2' }; }
      }
      else if (route.endsWith('/git/commits') && method === 'POST') data = { sha: 'new-head' };
      else if (route.endsWith('/git/refs/heads/main') && method === 'PATCH') data = {};
      else if (route === '/drive/v3/about') data = { user: { emailAddress: 'tester@example.org' } };
      else if (route.startsWith('/upload/drive/v3/files')) {
        driveDoc = JSON.parse(options.body.split('Content-Type: application/json\r\n\r\n')[1].split('\r\n--')[0]);
        data = { id: 'drive-id', version: String(++version) };
      }
      else if (route === '/drive/v3/files/drive-id') data = url.searchParams.has('alt') ? driveDoc : { version: String(version) };
      else if (route === '/drive/v3/files') data = { files: [{ id: 'drive-id', name: driveDoc.name }] };
      else throw new Error('Unexpected request: ' + method + ' ' + route);
      return Response.json(data);
    };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  for (const provider of ['GitHub','Google Drive']) {
    await change('# ' + provider);
    await button('Save as…').click();
    await button(provider).click();
    if (provider === 'GitHub') {
      await page.getByLabel('GitHub repository').selectOption('tester/resumes');
      await button('Save here').click();
    }
    await page.locator('#resume-library').waitFor({ state: 'hidden' });
    await button('My resumes').click();
    await page.locator('#local-projects button').filter({hasText: provider + ' ·'}).click();
    await page.frameLocator('#preview').getByRole('heading', { name: provider, exact: true }).waitFor();
    await change('# Revised ' + provider);
    await page.locator('#toast-container').evaluate(host => host.replaceChildren());
    await button('Save').click();
    await page.locator('#toast-container .toast-text').filter({hasText: 'Saved to ' + provider}).waitFor();
    await button('My resumes').click();
    await page.locator('#local-projects button').filter({hasText: provider + ' ·'}).click();
    await page.frameLocator('#preview').getByRole('heading', { name: 'Revised ' + provider, exact: true }).waitFor();
  }
  console.log('Desktop save, reopen and multi-page PDF export passed.');
} finally {
  await app.close();
  await rm(root, { force: true, recursive: true });
}
