export function initLibrary(loadProject) {
  const api = window.resumis;
  const el = id => document.getElementById(id);
  const dialog = el('resume-library'), status = el('library-status');
  const repos = el('repo-picker'), branches = el('branch-picker'), files = el('remote-projects');
  let working = false, save, provider, repositories;
  async function run(action) {
    if (working) return;
    working = true;
    try { await action(); }
    catch (error) { status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }
    finally { working = false; }
  }
  function button(id, action) { el(id).onclick = () => run(action); }
  function row(list, title, action) {
    const li = document.createElement('li'), button = document.createElement('button');
    button.textContent = title;
    button.onclick = () => run(action);
    li.append(button); list.append(li);
  }
  function reset() {
    el('cloud-tools').hidden = true;
    el('save-github').hidden = repos.hidden = branches.hidden = true;
    files.replaceChildren(); status.textContent = '';
  }
  async function show(saveAction) {
    save = saveAction;
    reset();
    dialog.showModal();
    el('open-tools').hidden = Boolean(save);
    el('library-title').textContent = save ? 'Save resume to' : 'My resumes';
    el('browse-project').textContent = save ? 'Local folder…' : 'Open folder…';
    if (save) return;
    const library = await api.library();
    const list = el('local-projects'); list.replaceChildren();
    for (const item of library.recent) row(list, item.name + ' · ' + item.folder, async () => {
      if (item.provider !== 'local') await authorize(item.provider);
      await edit(api.openRecent(item.key));
    });
    el('new-template').replaceChildren(...library.templates.map(name => new Option(name, name)));
  }
  async function edit(result) {
    const project = await result;
    if (project) { loadProject(project); dialog.close(); }
  }
  async function store(choice) { if (await save(choice)) dialog.close(); }
  async function authorize(selected) {
    let login = await api.accountStatus(selected);
    if (!login) {
      status.textContent = 'Finish signing in in your browser.';
      el('cancel-auth').hidden = false;
      try { login = await api.connect(selected); } finally { el('cancel-auth').hidden = true; }
    }
    return login;
  }
  async function browse(selected) {
    reset(); provider = selected;
    const login = await authorize(provider);
    el('account-name').textContent = login;
    el('cloud-tools').hidden = false;
    status.textContent = '';
    if (provider === 'google') {
      if (save) return store({ provider });
      const items = await api.driveFiles();
      for (const file of items) row(files, file.name, () => edit(api.cloudOpen('google', { id: file.id })));
      if (!items.length) status.textContent = 'No Resumis files in this Drive account.';
    } else {
      repositories = await api.githubRepos();
      repos.replaceChildren(new Option('Choose repository', ''), ...repositories.map(item => new Option(item.name, item.name)));
      repos.hidden = false;
    }
  }
  async function selectBranch() {
    files.replaceChildren();
    el('save-github').hidden = true;
    if (!branches.value) { status.textContent = 'Initialize the repository with a branch first.'; return; }
    status.textContent = '';
    if (save) { el('save-github').hidden = false; return; }
    const target = { repo: repos.value, branch: branches.value };
    const folders = await api.githubFolders(target.repo, target.branch);
    for (const folder of folders) row(files, folder.name, () => edit(api.cloudOpen('github', { ...target, folder: folder.name })));
    if (!folders.length) status.textContent = 'No resumes on this branch.';
  }
  repos.onchange = () => run(async () => {
    branches.hidden = el('save-github').hidden = true; files.replaceChildren();
    if (!repos.value) return;
    const names = await api.githubBranches(repos.value);
    branches.replaceChildren(...names.map(name => new Option(name, name)));
    branches.value = repositories.find(item => item.name === repos.value).branch;
    branches.hidden = false;
    await selectBranch();
  });
  branches.onchange = () => run(selectBranch);
  button('save-github', () => store({ provider, repo: repos.value, branch: branches.value }));
  button('open-project', () => show());
  button('browse-project', () => save ? store({ provider: 'local' }) : edit(api.open()));
  button('create-template', () => edit(api.newProject(el('new-template').value)));
  button('browse-github', () => browse('github'));
  button('browse-google', () => browse('google'));
  button('disconnect-account', async () => { await api.disconnect(provider); reset(); });
  button('close-library', () => dialog.close());
  el('cancel-auth').onclick = () => api.cancelAuth();
  dialog.addEventListener('cancel', event => { if (working) { event.preventDefault(); api.cancelAuth(); } });
  return { open: () => run(() => show()), choose: callback => run(() => show(callback)), close: () => { if (dialog.open) dialog.close(); } };
}
