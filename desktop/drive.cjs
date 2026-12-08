const auth = require('./auth.cjs');
const { randomUUID } = require('node:crypto');
const host = 'https://www.googleapis.com';
async function request(route, options = {}) {
  const response = await fetch(host + route, { ...options, headers: { ...options.headers, Authorization: 'Bearer ' + await auth.token('google') }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) {
    if (response.status === 412) throw new Error('The Drive file changed. Reopen it or use Save as.');
    throw new Error('Google Drive: ' + ((await response.json().catch(() => ({}))).error?.message || response.status));
  }
  return response;
}
async function list() {
  let token;
  const files = [];
  do {
    const params = new URLSearchParams({ q: "trashed = false and appProperties has { key='resumis' and value='1' }", fields: 'nextPageToken,files(id,name)', pageSize: '100', orderBy: 'modifiedTime desc' });
    if (token) params.set('pageToken',token);
    const batch = await (await request('/drive/v3/files?' + params)).json();
    files.push(...batch.files); token = batch.nextPageToken;
  } while (token);
  return files;
}
async function open(target) {
  const path = '/drive/v3/files/' + encodeURIComponent(target.id);
  const meta = await (await request(path + '?fields=version')).json();
  const response = await request(path + '?alt=media');
  const project = await response.json();
  if (project.format !== 'resumis/1' || ['name','style','content','photo'].some(key => typeof project[key] !== 'string')) throw new Error('Invalid Resumis file.');
  const version = meta.version;
  return { target: { ...target, version }, project };
}
async function save(target, project) {
  const boundary = 'resumis-' + randomUUID();
  const meta = { name: project.name + '.resumis.json', mimeType: 'application/json', appProperties: { resumis: '1' } };
  const content = JSON.stringify({ ...project, format: 'resumis/1' });
  const body = '--' + boundary + '\r\nContent-Type: application/json; charset=utf-8\r\n\r\n' + JSON.stringify(meta)
    + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + content + '\r\n--' + boundary + '--\r\n';
  const suffix = target.id ? '/' + encodeURIComponent(target.id) : '';
  let etag;
  if (target.id) {
    const metadata = await request('/drive/v3/files' + suffix + '?fields=version');
    if ((await metadata.json()).version !== target.version) throw new Error('The Drive file changed. Reopen it or use Save as.');
    etag = metadata.headers.get('etag');
  }
  const response = await request('/upload/drive/v3/files' + suffix + '?uploadType=multipart&fields=id,version', { method: target.id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary, ...(etag && { 'If-Match': etag }) }, body });
  const data = await response.json();
  return { ...target, id: data.id, version: data.version };
}
module.exports = { open, save, list };
