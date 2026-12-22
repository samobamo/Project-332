const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  openPath: (filePath) => ipcRenderer.invoke('file:openPath', filePath),
  saveFileAs: (content) => ipcRenderer.invoke('dialog:saveFileAs', content),
  saveFile: (filePath, content) => ipcRenderer.invoke('file:save', filePath, content),
  checkExternalChange: (filePath) => ipcRenderer.invoke('file:checkExternalChange', filePath),
  confirm: (options) => ipcRenderer.invoke('dialog:confirm', options),
  saveRecovery: (tabs) => ipcRenderer.invoke('recovery:save', tabs),
  loadRecovery: () => ipcRenderer.invoke('recovery:load'),
  openSchemaDialog: () => ipcRenderer.invoke('dialog:openSchema'),
  listRecent: () => ipcRenderer.invoke('recent:list'),
  showItemInFolder: (filePath) => ipcRenderer.invoke('shell:showItemInFolder', filePath),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  setTheme: (theme) => ipcRenderer.invoke('window:setTheme', theme),
  requestCloseConfirmation: (documentName) => ipcRenderer.invoke('app:close-confirmation', documentName),
  acknowledgeCloseRequest: () => ipcRenderer.send('app:close-ack'),
  approveClose: () => ipcRenderer.send('app:approve-close'),
  onCloseRequest: (callback) => ipcRenderer.on('app:request-close', callback),
  getPendingUpdate: () => ipcRenderer.invoke('update:pending'),
  onUpdateReady: (callback) => ipcRenderer.on('update:ready', (_evt, version) => callback(version)),
  installUpdate: () => ipcRenderer.send('update:install'),

  onMenu: (channel, callback) => {
    const validChannels = [
      'menu:new',
      'menu:open',
      'menu:open-path',
      'menu:save',
      'menu:save-as',
      'menu:undo',
      'menu:redo',
      'menu:find',
    ];
    if (!validChannels.includes(channel)) return;
    ipcRenderer.on(channel, (_evt, ...args) => callback(...args));
  },
});
