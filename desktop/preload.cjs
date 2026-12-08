const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('resumis', {
  onTemplate: callback => ipcRenderer.on('project-loaded', (_, project) => callback(project)),
  open: () => ipcRenderer.invoke('project-open'),
  save: project => ipcRenderer.invoke('project-save', project),
  pdf: (html, name, paper) => ipcRenderer.invoke('project-pdf', html, name, paper),
  dirty: value => ipcRenderer.send('project-dirty', value),
});
