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
    shell.openExternal = async url => { if (url !== 'https://github.com/login/device') throw new Error('Unexpected URL'); };
    const answers = {
      '/login/device/code': { user_code: 'TEST-CODE', device_code: 'test', expires_in: 120, interval: 5 },
      '/login/oauth/access_token': { access_token: 'test-token' },
      '/user': { login: 'tester' },
      '/user/repos': [{ full_name: 'tester/resumes', default_branch: 'main' }],
      '/repos/tester/resumes/git/trees/main': { tree: [
        { type: 'blob', path: 'Example/resume.md', sha: 'a'.repeat(40) },
        { type: 'blob', path: 'Example/style.css', sha: 'b'.repeat(40) },
      ] },
    };
    globalThis.fetch = async url => {
      const path = new URL(url).pathname;
      const data = answers[path] || (path.includes('/git/blobs/') && {
        content: Buffer.from(path.endsWith('a') ? '# Imported resume' : 'body {color: black}').toString('base64'), encoding: 'base64',
      });
      if (!data) throw new Error('Unexpected request: ' + path);
      return Response.json(data);
    };
  });
  await page.getByRole('button', { name: 'My resumes' }).click();
  await page.getByRole('button', { name: 'Connect GitHub' }).click();
  await page.getByText('TEST-CODE').waitFor();
  await page.getByRole('button', { name: 'Browse repositories' }).click();
  await page.getByLabel('GitHub repository').selectOption('tester/resumes');
  await page.getByRole('button', { name: 'Example', exact: true }).click();
  await page.frameLocator('#preview').getByRole('heading', { name: 'Imported resume' }).waitFor();
  await page.getByRole('button', { name: 'My resumes' }).click();
  await page.getByRole('button', { name: 'Disconnect @tester' }).click();
  await page.getByRole('button', { name: 'Connect GitHub' }).waitFor();
  console.log('Desktop save, reopen and multi-page PDF export passed.');
} finally {
  await app.close();
  await rm(root, { force: true, recursive: true });
}
