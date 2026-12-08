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
  await page.frameLocator('#preview').locator('h1').waitFor();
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
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.frameLocator('#preview').getByRole('heading', { name: 'Local resume' }).waitFor();
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await page.getByText('PDF exported.', { exact: true }).waitFor();
  const data = (await readFile(pdf)).toString('latin1');
  assert.ok(data.startsWith('%PDF-'));
  assert.ok((data.match(/\/Type \/Page\b/g) || []).length >= 2);
  console.log('Desktop save, reopen and multi-page PDF export passed.');
} finally {
  await app.close();
  await rm(root, { force: true, recursive: true });
}
