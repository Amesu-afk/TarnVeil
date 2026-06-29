const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronSafeStorage', {
  encrypt: (text) => ipcRenderer.invoke('safe-encrypt', text),
  decrypt: (text) => ipcRenderer.invoke('safe-decrypt', text),
  isAvailable: () => ipcRenderer.invoke('safe-is-available')
})
