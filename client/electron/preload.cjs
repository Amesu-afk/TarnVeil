const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronSafeStorage', {
  encrypt: (text) => ipcRenderer.invoke('safe-encrypt', text),
  decrypt: (text) => ipcRenderer.invoke('safe-decrypt', text),
  isAvailable: () => ipcRenderer.invoke('safe-is-available')
})

// Мост обновлений десктоп-приложения (см. DesktopUpdatePrompt.tsx): версия установленной
// сборки + скачивание и запуск установщика главным процессом с прогрессом загрузки.
contextBridge.exposeInMainWorld('electronApp', {
  getVersion: () => ipcRenderer.invoke('app-get-version'),
  downloadAndInstallUpdate: (url, sha256) => ipcRenderer.invoke('update-download-install', url, sha256),
  // Возвращает функцию отписки — модалка снимает слушатель при размонтировании
  onUpdateDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress)
    ipcRenderer.on('update-download-progress', listener)
    return () => ipcRenderer.removeListener('update-download-progress', listener)
  }
})

// Локальный набор шумов для дообучения SmartNet. Renderer передаёт только WAV и
// фиксированную категорию; путь выбирает и проверяет main process.
contextBridge.exposeInMainWorld('electronNoiseDataset', {
  status: () => ipcRenderer.invoke('noise-dataset-status'),
  saveSample: (category, wav, metadata) => ipcRenderer.invoke('noise-dataset-save', category, wav, metadata),
  openFolder: () => ipcRenderer.invoke('noise-dataset-open-folder')
})
