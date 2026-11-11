const en = new URLSearchParams(location.search).get('lang') === 'en'
if (en) {
  document.documentElement.lang = 'en'
  document.querySelectorAll('[data-en]').forEach(element => { element.textContent = element.dataset.en })
  document.title = 'Check denoising on your recording — TarnVeil'
}
const fileInput = document.querySelector('#audio-file')
const processButton = document.querySelector('#process')
const cancelButton = document.querySelector('#cancel')
const status = document.querySelector('#audio-status')
const progress = document.querySelector('#audio-progress')
const result = document.querySelector('#result')
const player = document.querySelector('#result-player')
const before = document.querySelector('#before')
const after = document.querySelector('#after')
const download = document.querySelector('#save-result')
let controller
let urls = []
let selected = 0
const goal = name => window.tarnveilGoal?.(name)
const message = (ru, english) => { status.textContent = en ? english : ru }
function release() {
  player.pause()
  player.removeAttribute('src')
  player.load()
  urls.forEach(url => URL.revokeObjectURL(url))
  urls = []
  download.removeAttribute('href')
  result.hidden = true
}
function wav(samples) {
  const bytes = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(bytes)
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 48000, true); view.setUint32(28, 96000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => { const value = Math.max(-1, Math.min(1, sample)); view.setInt16(44 + index * 2, value * (value < 0 ? 32768 : 32767), true) })
  return new Blob([bytes], { type: 'audio/wav' })
}
function select(index) {
  if (!urls.length || selected === index) return
  const time = player.currentTime
  const playing = !player.paused
  selected = index
  player.src = urls[index]
  player.currentTime = time
  before.setAttribute('aria-pressed', String(index === 0))
  after.setAttribute('aria-pressed', String(index === 1))
  if (playing) void player.play().catch(() => message('Нажмите воспроизведение ещё раз.', 'Press play again.'))
  goal('demo_compared')
}
before.addEventListener('click', () => select(0))
after.addEventListener('click', () => select(1))
fileInput.addEventListener('change', () => { release(); status.textContent = '' })
cancelButton.addEventListener('click', () => controller?.abort())
processButton.addEventListener('click', async () => {
  const file = fileInput.files?.[0]
  if (!file) { message('Сначала выберите аудиофайл.', 'Choose an audio file first.'); return }
  if (file.size > 16 * 1024 * 1024) { message('Выберите файл не больше 16 МБ.', 'Choose a file smaller than 16 MB.'); return }
  release()
  controller = new AbortController()
  const signal = controller.signal
  processButton.disabled = true
  fileInput.disabled = true
  cancelButton.hidden = false
  progress.hidden = false
  progress.value = 0
  let context
  try {
    message('Открываем запись…', 'Opening recording…')
    context = new AudioContext({ sampleRate: 48000 })
    // Decode locally. Neither the file nor its name enters analytics or a request.
    const buffer = await context.decodeAudioData(await file.arrayBuffer())
    signal.throwIfAborted()
    if (buffer.duration < 2 || buffer.duration > 30) throw new Error('DURATION')
    if (buffer.numberOfChannels > 2) throw new Error('CHANNELS')
    const input = new Float32Array(buffer.length)
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const channel = buffer.getChannelData(ch)
      for (let i = 0; i < input.length; i++) input[i] += channel[i] / buffer.numberOfChannels
    }
    if (!input.every(Number.isFinite)) throw new Error('INVALID_INPUT')
    await context.close()
    context = null
    message('Загружаем модель, затем обработаем запись…', 'Loading model, then processing your recording…')
    goal('audio_check_started')
    const { processAudioFile } = await import('../src/marketing/processAudioFile')
    signal.throwIfAborted()
    const output = await processAudioFile(input, signal, value => {
      progress.value = value
      message(`Обработка: ${Math.round(value * 100)}%`, `Processing: ${Math.round(value * 100)}%`)
    })
    signal.throwIfAborted()
    // Apply a SINGLE shared gain if processing overshoots, so a louder track
    // cannot win the comparison and PCM conversion does not clip just one side.
    let peak = 1
    for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]), Math.abs(output[i]))
    if (peak > 1) { for (let i = 0; i < input.length; i++) { input[i] /= peak; output[i] /= peak } }
    urls = [URL.createObjectURL(wav(input)), URL.createObjectURL(wav(output))]
    selected = 0
    before.setAttribute('aria-pressed', 'true')
    after.setAttribute('aria-pressed', 'false')
    player.src = urls[0]
    download.href = urls[1]
    result.hidden = false
    message('Готово. Послушайте обе версии.', 'Ready. Listen to both versions.')
    goal('audio_check_succeeded')
  } catch (error) {
    if (error.name === 'AbortError') message('Обработка отменена.', 'Processing cancelled.')
    else if (error.message === 'DURATION') message('Нужна запись длиной от 2 до 30 секунд.', 'Choose a recording between 2 and 30 seconds.')
    else if (error.message === 'CHANNELS') message('Нужна запись с одним или двумя каналами.', 'Choose a mono or stereo recording.')
    else message('Не удалось обработать запись. Попробуйте короткий WAV в другом браузере или послушайте готовый пример.', 'Could not process the recording. Try a short WAV in another browser or listen to the prepared sample.')
  } finally {
    await context?.close().catch(() => {})
    controller = null
    processButton.disabled = false
    fileInput.disabled = false
    cancelButton.hidden = true
    progress.hidden = true
  }
})
window.addEventListener('pagehide', () => { controller?.abort(); release() })
