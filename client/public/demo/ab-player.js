/* Сравнение «до/после» для демонстрации шумоподавления.

   Три дорожки — одна и та же запись, поэтому сравнивать их по очереди бесполезно:
   пока переключаешься, слуховая память уже стёрлась. Здесь они играют
   одновременно, а переключатель меняет только громкость, так что разница слышна
   на одном и том же слоге.

   Файлы грузятся не раньше первого нажатия (preload="none"): страница обязана
   открываться мгновенно, а звук нужен лишь тому, кто действительно нажал. */
(function () {
  'use strict'

  var root = document.querySelector('[data-ab]')
  if (!root) return

  var audios = Array.prototype.slice.call(root.querySelectorAll('audio'))
  var buttons = Array.prototype.slice.call(root.querySelectorAll('.ab-track'))
  var playButton = root.querySelector('.ab-play')
  var progress = root.querySelector('.ab-progress')
  var timeLabel = root.querySelector('.ab-time')
  var status = root.querySelector('.ab-status')
  var iconPlay = root.querySelector('[data-icon="play"]')
  var iconPause = root.querySelector('[data-icon="pause"]')
  if (!audios.length || !playButton) return

  var text = {
    loading: root.getAttribute('data-text-loading') || 'Загружаем запись…',
    failed: root.getAttribute('data-text-failed') || 'Не удалось загрузить запись',
    playLabel: root.getAttribute('data-text-play') || 'Воспроизвести',
    pauseLabel: root.getAttribute('data-text-pause') || 'Пауза'
  }

  var current = 0
  var started = false
  var loading = false
  var measuredPlay = false

  function applyVolume() {
    audios.forEach(function (audio, index) {
      audio.volume = index === current ? 1 : 0
    })
    buttons.forEach(function (button, index) {
      button.setAttribute('aria-pressed', String(index === current))
    })
  }

  function formatTime(seconds) {
    if (!isFinite(seconds)) seconds = 0
    var whole = Math.floor(seconds)
    var mm = Math.floor(whole / 60)
    var ss = whole % 60
    return mm + ':' + (ss < 10 ? '0' : '') + ss
  }

  function render() {
    var lead = audios[current]
    var duration = lead.duration || 0
    var position = lead.currentTime || 0
    if (progress) progress.style.width = duration ? (position / duration) * 100 + '%' : '0'
    // При preload="none" длительность неизвестна до первого нажатия. Затирать ею
    // подпись нельзя: разметка уже несёт верное «0:00 / 0:12», а «0:00 / 0:00»
    // читается как сломанный плеер ещё до того, как его успели попробовать.
    if (timeLabel && duration) {
      timeLabel.textContent = formatTime(position) + ' / ' + formatTime(duration)
    }
  }

  function setIcon(playing) {
    if (iconPlay) iconPlay.style.display = playing ? 'none' : ''
    if (iconPause) iconPause.style.display = playing ? '' : 'none'
    playButton.setAttribute('aria-label', playing ? text.pauseLabel : text.playLabel)
  }

  // Дорожки расходятся на десятки миллисекунд — этого хватает, чтобы щелчок в
  // одной звучал позже, чем в другой, и сравнение переставало быть честным.
  // Ведущая дорожка — звучащая; остальные подтягиваются к ней.
  function resync() {
    var lead = audios[current]
    audios.forEach(function (audio, index) {
      if (index === current) return
      // Порог тесный намеренно: перемотка слышна только на звучащей дорожке, а её
      // как раз не трогаем — подтягиваются молчащие, и разъехаться им не дают.
      if (Math.abs(audio.currentTime - lead.currentTime) > 0.01) audio.currentTime = lead.currentTime
    })
  }

  function tick() {
    if (audios[current].paused) return
    render()
    resync()
    window.requestAnimationFrame(tick)
  }

  function showStatus(message) {
    if (!status) return
    status.textContent = message || ''
    status.hidden = !message
  }

  function start() {
    if (loading) return
    loading = true
    showStatus(text.loading)
    // play() у всех сразу — единственный способ уложиться в один пользовательский
    // жест: браузеры на телефонах разрешают звук только внутри обработчика клика.
    Promise.all(audios.map(function (audio) {
      audio.load()
      return audio.play()
    })).then(function () {
      loading = false
      started = true
      if (!measuredPlay) {
        measuredPlay = true
        window.tarnveilGoal?.('demo_played')
      }
      showStatus('')
      setIcon(true)
      applyVolume()
      window.requestAnimationFrame(tick)
    }).catch(function () {
      loading = false
      audios.forEach(function (audio) { audio.pause() })
      showStatus(text.failed)
      setIcon(false)
    })
  }

  playButton.addEventListener('click', function () {
    if (!started || audios[current].ended) {
      audios.forEach(function (audio) { audio.currentTime = 0 })
      start()
      return
    }
    if (audios[current].paused) {
      audios.forEach(function (audio) { void audio.play() })
      setIcon(true)
      window.requestAnimationFrame(tick)
    } else {
      audios.forEach(function (audio) { audio.pause() })
      setIcon(false)
    }
  })

  buttons.forEach(function (button, index) {
    button.addEventListener('click', function () {
      if (current !== index && started) window.tarnveilGoal?.('demo_compared')
      current = index
      applyVolume()
      resync()
      render()
    })
  })

  audios.forEach(function (audio) {
    audio.addEventListener('ended', function () {
      audios.forEach(function (item) {
        item.pause()
        item.currentTime = 0
      })
      setIcon(false)
      render()
    })
    audio.addEventListener('loadedmetadata', render)
    // requestAnimationFrame рисует плавно, но в фоновой вкладке не вызывается вовсе.
    // timeupdate приходит и там, поэтому вернувшийся слушатель видит верное время,
    // а дорожки не успевают разъехаться, пока на страницу никто не смотрит.
    audio.addEventListener('timeupdate', function () {
      if (audio !== audios[current]) return
      render()
      resync()
    })
  })

  applyVolume()
  setIcon(false)
  render()
})()
