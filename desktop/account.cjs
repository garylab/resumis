const auth = require('./auth.cjs');
async function api(route, token, method, body) {
  const response = await fetch('https://api.github.com' + route, {
    method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'Resumis-Desktop' },
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 409 && route.includes('/git/trees/')) return { tree: [] };
  if (!response.ok) throw new Error(response.status === 401 ? 'GitHub authorization expired. Disconnect and reconnect.' : 'GitHub: ' + (await response.json()).message);
  return response.json();
}
async function request(route, method = 'GET', body) {
  return api(route, await auth.token('github'), method, body);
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
async function branches(repo) {
  const names = [];
  for (let page = 1; ; page++) {
    const batch = await request(repoPath(repo) + '/branches?per_page=100&page=' + page);
    names.push(...batch.map(item => item.name));
    if (batch.length < 100) return names;
  }
}
async function headTree(repo, branch) {
  const base = repoPath(repo);
  const head = await request(base + '/commits/' + encodeURIComponent(branch));
  const root = await request(base + '/git/trees/' + head.commit.tree.sha);
  if (root.truncated) throw new Error('Repository is too large.');
  return { head, entries: root.tree };
}
async function open(target) {
  const { entries } = await headTree(target.repo, target.branch);
  const folder = entries.find(item => item.path === target.folder && item.type === 'tree');
  if (!folder) throw new Error('Resume folder no longer exists.');
  const files = await request(repoPath(target.repo) + '/git/trees/' + folder.sha);
  const sha = name => files.tree.find(item => item.path === name && item.type === 'blob')?.sha;
  const project = await importProject(target.repo, { name: target.folder, content: sha('resume.md'), style: sha('style.css'), photo: sha('photo.jpg') });
  if (sha('resumis.json')) {
    const meta = await request(repoPath(target.repo) + '/git/blobs/' + sha('resumis.json'));
    project.name = JSON.parse(Buffer.from(meta.content, 'base64')).name || project.name;
  }
  return { project, target: { ...target, version: folder.sha } };
}
async function save(target, project) {
  const { repo, branch, folder, version } = target;
  if (!folder || /[/\\\x00-\x1f]/.test(folder) || ['.', '..'].includes(folder)) throw new Error('Choose a valid resume name for the GitHub folder.');
  const base = repoPath(repo);
  const { head, entries } = await headTree(repo, branch);
  const previous = entries.find(item => item.path === folder);
  if (previous?.sha !== version) throw new Error('This folder already exists or changed on GitHub. Reopen it or use Save as.');
  const tree = [['resume.md',project.content], ['style.css',project.style], ['resumis.json',JSON.stringify({ name: project.name })]]
    .map(([path,content]) => ({ path, content, mode: '100644', type: 'blob' }));
  if (project.photo) {
    const blob = await request(base + '/git/blobs', 'POST', { encoding: 'base64', content: project.photo.split(',')[1] });
    tree.push({ path: 'photo.jpg', mode: '100644', type: 'blob', sha: blob.sha });
  } else if (version) {
    const old = await request(base + '/git/trees/' + version);
    if (old.tree.some(item => item.path === 'photo.jpg')) tree.push({ path: 'photo.jpg', mode: '100644', type: 'blob', sha: null });
  }
  const sub = await request(base + '/git/trees', 'POST', { base_tree: version, tree });
  if (sub.sha !== version) {
    const root = await request(base + '/git/trees', 'POST', { base_tree: head.commit.tree.sha, tree: [{ path: folder, type: 'tree', mode: '040000', sha: sub.sha }] });
    const commit = await request(base + '/git/commits', 'POST', { message: 'Save ' + project.name, tree: root.sha, parents: [head.sha] });
    await request(base + '/git/refs/heads/' + branch.split('/').map(encodeURIComponent).join('/'), 'PATCH', { sha: commit.sha, force: false });
  }
  return { ...target, version: sub.sha };
}
module.exports = { repositories, branches, folders, open, save };
