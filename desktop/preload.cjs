const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('resumis', {
  onTemplate: callback => ipcRenderer.on('project-loaded', (_, project) => callback(project)),
  library: (...args) => ipcRenderer.invoke('library', ...args),
  openRecent: (...args) => ipcRenderer.invoke('library-open', ...args),
  newProject: (...args) => ipcRenderer.invoke('library-new', ...args),
  githubStatus: (...args) => ipcRenderer.invoke('github-status', ...args),
  githubStart: (...args) => ipcRenderer.invoke('github-start', ...args),
  githubPoll: (...args) => ipcRenderer.invoke('github-poll', ...args),
  githubCancel: (...args) => ipcRenderer.invoke('github-cancel', ...args),
  githubDisconnect: (...args) => ipcRenderer.invoke('github-disconnect', ...args),
  githubRepos: (...args) => ipcRenderer.invoke('github-repos', ...args),
  githubFolders: (...args) => ipcRenderer.invoke('github-folders', ...args),
  githubImport: (...args) => ipcRenderer.invoke('github-import', ...args),
  open: () => ipcRenderer.invoke('project-open'),
  save: project => ipcRenderer.invoke('project-save', project),
  pdf: (html, name, paper) => ipcRenderer.invoke('project-pdf', html, name, paper),
  dirty: value => ipcRenderer.send('project-dirty', value),
});
