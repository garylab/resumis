import { cp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { render } from '../src/views.js';
import { resumes } from '../src/generated/data.js';

const out = 'dist/desktop';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('public/static', out + '/static', { recursive: true });
for (const file of ['main.cjs', 'preload.cjs', 'project.cjs', 'account.cjs', 'auth.cjs', 'drive.cjs']) await cp('desktop/' + file, out + '/' + file);
await cp('LICENSE', out + '/LICENSE');
const vendor = out + '/static/vendor';
for (const file of ['lib/codemirror.css', 'lib/codemirror.js', 'mode/markdown/markdown.js', 'mode/css/css.js', 'LICENSE']) {
  await cp('node_modules/codemirror/' + file, vendor + '/codemirror/' + file);
}
for (const file of ['marked.min.js', 'LICENSE.md']) await cp('node_modules/marked/' + file, vendor + '/marked/' + file);
await writeFile(out + '/templates.json', JSON.stringify(Object.values(resumes).map(({name, content, css}) => ({name, content, style: css, photo: ''}))));
const sample = resumes['Full Stack Engineer'];
const response = render('resume.html', {
  desktop: true, name: 'Untitled Resume', content: sample.content, style: sample.css, seo: { title: 'Resume' },
}, new Request('https://app.local/'), {});
await writeFile(out + '/index.html', await response.text());
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
await writeFile(out + '/package.json', JSON.stringify({ name: 'resumis', productName: 'Resumis', version, main: 'main.cjs' }));
