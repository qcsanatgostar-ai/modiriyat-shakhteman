'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Only exposed to the local offline page; harmless on the website.
contextBridge.exposeInMainWorld('desktopApp', {
  retry: () => ipcRenderer.send('retry')
});
