export function initLibrary(loadProject) {
  const api = window.resumis;
  const byId = id => document.getElementById(id);
  const dialog = byId('resume-library');
  const status = byId('library-status');
  const picker = byId('repo-picker');
  const prompt = byId('device-prompt');
  let login, timer, repos = [], working = false;

  function row(list, label, action) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.textContent = label;
    button.addEventListener('click', () => run(action));
    li.append(button);
    list.append(li);
  }
  async function run(action) {
    if (working) return;
    working = true;
    try { await action(); }
    catch (error) { status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }
    finally { working = false; }
  }
  function account(name) {
    login = name;
    byId('github-account').textContent = login ? 'Disconnect @' + login : 'Connect GitHub';
    byId('browse-github').hidden = !login;
    picker.hidden = true;
    byId('remote-projects').replaceChildren();
  }
  async function openLibrary() {
    if (!dialog.open) dialog.showModal();
    const library = await api.library();
    const list = byId('local-projects');
    list.replaceChildren();
    for (const item of library.recent) row(list, item.name + ' · ' + item.folder, () => edit(api.openRecent(item.folder)));
    byId('new-template').replaceChildren(...library.templates.map(name => new Option(name, name)));
    status.textContent = library.recent.length ? '' : 'Open a resume folder or start from a template.';
    try { account(await api.githubStatus()); }
    catch (error) { account('saved account'); throw error; }
  }
  async function edit(result, imported = false) {
    const project = await result;
    if (!project) return;
    loadProject(project);
    api.dirty(imported);
    dialog.close();
  }
  async function cancel() {
    clearTimeout(timer);
    if (!prompt.hidden) {
      prompt.hidden = true;
      await api.githubCancel();
    }
  }
  function schedule(delay) {
    timer = setTimeout(() => {
      if (working) { schedule(500); return; }
      run(async () => {
        try {
          const result = await api.githubPoll();
          if (result.delay) { schedule(result.delay); return; }
          account(result.login);
          status.textContent = 'GitHub connected.';
          prompt.hidden = true;
        } catch (error) { prompt.hidden = true; throw error; }
      });
    }, delay);
  }
  function click(id, action) { byId(id).addEventListener('click', () => run(action)); }
  click('open-project', openLibrary);
  click('browse-project', () => edit(api.open()));
  click('create-template', () => edit(api.newProject(byId('new-template').value)));
  click('close-library', () => dialog.close());
  click('cancel-device', cancel);
  click('github-account', async () => {
    if (login) {
      await api.githubDisconnect();
      account(null);
      status.textContent = 'Disconnected.';
    } else if (prompt.hidden) {
      const result = await api.githubStart();
      byId('device-code').textContent = result.code;
      prompt.hidden = false;
      status.textContent = 'Waiting for authorization…';
      schedule(result.delay);
    }
  });
  click('browse-github', async () => {
    status.textContent = 'Loading repositories…';
    repos = await api.githubRepos();
    picker.replaceChildren(new Option('Select a repository', ''), ...repos.map(repo => new Option(repo.name, repo.name)));
    picker.hidden = false;
    byId('remote-projects').replaceChildren();
    status.textContent = repos.length ? '' : 'No accessible repositories.';
  });
  picker.addEventListener('change', () => run(async () => {
    const repo = repos.find(item => item.name === picker.value);
    const list = byId('remote-projects');
    list.replaceChildren();
    if (!repo) return;
    picker.disabled = true;
    try {
      status.textContent = 'Loading resumes…';
      const folders = await api.githubFolders(repo.name, repo.branch);
      for (const folder of folders) row(list, folder.name, () => edit(api.githubImport(repo.name, folder), true));
      status.textContent = folders.length ? 'Select a resume to open a local copy.' : 'No resume folders on ' + repo.branch + '.';
    } finally { picker.disabled = false; }
  }));
  dialog.addEventListener('cancel', event => { if (working) event.preventDefault(); });
  dialog.addEventListener('close', () => { cancel().catch(error => errorToast(error.message)); });
  return { open: () => run(openLibrary), close: () => { if (dialog.open) dialog.close(); } };
}
