/* global window */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronSmartNet', {
  requestPort: id => ipcRenderer.send('smartnet-native-open', id),
  close: id => ipcRenderer.send('smartnet-native-close', id)
})
ipcRenderer.on('smartnet-native-port', (event, { id }) => {
  if (event.ports.length !== 1) return
  window.postMessage({ type: 'tarnveil-smartnet-native-bootstrap', id, available: true }, '*', event.ports)
})
ipcRenderer.on('smartnet-native-unavailable', (_event, id) => {
  window.postMessage({ type: 'tarnveil-smartnet-native-bootstrap', id, available: false }, '*')
})

contextBridge.exposeInMainWorld('electronSafeStorage', {
  encrypt: (text) => ipcRenderer.invoke('safe-encrypt', text),
  decrypt: (text) => ipcRenderer.invoke('safe-decrypt', text),
  isAvailable: () => ipcRenderer.invoke('safe-is-available')
})

// Мост обновлений десктоп-приложения (см. DesktopUpdatePrompt.tsx): версия установленной
// сборки + скачивание и запуск установщика главным процессом с прогрессом загрузки.
contextBridge.exposeInMainWorld('electronApp', {
  getVersion: () => ipcRenderer.invoke('app-get-version'),
  checkForUpdate: () => ipcRenderer.invoke('update-check'),
  // URL и хэш намеренно не принимаются из renderer: main process использует только
  // данные из манифеста, проверенного закреплённым Ed25519/minisign-ключом.
  downloadAndInstallUpdate: () => ipcRenderer.invoke('update-download-install'),
  // Возвращает функцию отписки — модалка снимает слушатель при размонтировании
  onUpdateDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('update-download-progress', listener)
    return () => ipcRenderer.removeListener('update-download-progress', listener)
  }
})

// Локальный набор шумов для дообучения SmartNet — только dev-сборка. В
// установленном приложении main process не регистрирует эти IPC-каналы, и мост
// не должен даже появляться в window.
if (process.argv.includes('--tarnveil-dev')) {
  contextBridge.exposeInMainWorld('electronNoiseDataset', {
    status: () => ipcRenderer.invoke('noise-dataset-status'),
    saveSample: (category, wav, metadata) => ipcRenderer.invoke('noise-dataset-save', category, wav, metadata),
    openFolder: () => ipcRenderer.invoke('noise-dataset-open-folder')
  })
}
