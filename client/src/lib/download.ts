// Скачивание вложений под ИСХОДНЫМ именем файла.
//
// Атрибут download браузер применяет только к своему origin (а также к blob:/data:).
// В dev-сборке клиент живёт на :5173, а файлы — на :3001, поэтому атрибут игнорируется,
// и браузер сохраняет файл под случайным серверным именем (или открывает его вкладкой).
// Чужой файл сначала перекачиваем в blob и отдаём загрузчику уже локальную ссылку —
// имя из сообщения при этом сохраняется.

function safeName(filename: string): string {
  const name = filename.trim().replace(/[\\/:*?"<>|]+/g, '_')
  return name || 'файл'
}

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export async function downloadFile(url: string, filename: string): Promise<void> {
  const name = safeName(filename)
  // Уже локальные ссылки (расшифрованное вложение, data:) скачиваются напрямую.
  if (/^(?:blob:|data:)/i.test(url)) {
    triggerDownload(url, name)
    return
  }
  try {
    const absolute = new URL(url, window.location.href)
    if (absolute.origin === window.location.origin) {
      triggerDownload(absolute.href, name)
      return
    }
    const response = await fetch(absolute.href)
    if (!response.ok) throw new Error(`Не удалось скачать файл (${response.status})`)
    const objectUrl = URL.createObjectURL(await response.blob())
    try {
      triggerDownload(objectUrl, name)
    } finally {
      // Отзываем не мгновенно: браузер должен успеть забрать ссылку на скачивание.
      setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
    }
  } catch {
    // Запасной путь — отдаём ссылку браузеру. Сервер помечает не-картинки
    // Content-Disposition: attachment, так что файл всё равно скачается — пусть
    // и с серверным именем: лучше так, чем никак.
    triggerDownload(url, name)
  }
}
