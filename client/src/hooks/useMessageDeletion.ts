import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { animateCircleDeletion, type DeletionAnimation } from '../lib/circleDeletion'

// Эффект удаления: сам пузырь дробится на клоны-осколки и разлетается
// (см. playMessageDeletionAnimation) — декоративной сетки частиц больше нет.
const DELETE_ANIMATION_MS = 1200

// Прозрачный цвет (у пузыря-обводки заливки нет): rgba с нулевой альфой или ключевое
// слово. Песку такой «цвет» не годится — он был бы невидим.
function isTransparent(color: string): boolean {
  const value = color.trim().toLowerCase()
  return value === 'transparent' || /^rgba\(.+,\s*0(\.0+)?\)$/.test(value)
}

// Анимация удаления сообщения: распад пузыря на осколки, снапшоты на время
// подтверждения и откат, если удаление не подтвердилось. Вынесена из DmPage
// целиком; страница владеет только списком сообщений (setMessages) и снимком
// актуальной версии строки (getSnapshot).
export function useMessageDeletion<M extends { id: string; deletedAt?: string | null }>({
  getSnapshot,
  setMessages
}: {
  getSnapshot: (id: string) => M | undefined
  setMessages: Dispatch<SetStateAction<M[]>>
}) {
  // Удаляемые сообщения: гвард от двойного запуска анимации исчезновения (своё + эхо сокета).
  const fadingRef = useRef<Set<string>>(new Set())
  // Пока удаление подтверждается, реконнект/догрузка истории не должны заменить строку
  // на deletedAt-сообщение раньше, чем она успеет проиграть анимацию.
  const deletingMessageIdsRef = useRef<Set<string>>(new Set())
  // Класс удаления должен появиться сразу после подтверждения, до ответа API. Иначе socket
  // успевает заменить сообщение на deletedAt-версию, а React убирает строку раньше анимации.
  const [deletingMessageIds, setDeletingMessageIds] = useState<Set<string>>(new Set())
  const deletionTimersRef = useRef<Map<string, number>>(new Map())
  const deletionAnimationsRef = useRef<Map<string, DeletionAnimation[]>>(new Map())
  // Если сокет успел прислать deletedAt-версию, на время анимации оставляем исходное
  // содержимое пузыря, а не пустую серверную заглушку.
  const deletionSnapshotsRef = useRef<Map<string, M>>(new Map())

  function findMessageRow(id: string): HTMLElement | null {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-mid]')).find((element) => element.dataset.mid === id) ?? null
  }

  function cancelMessageDeletionAnimation(id: string) {
    const animations = deletionAnimationsRef.current.get(id)
    if (!animations) return
    animations.forEach((animation) => animation.cancel())
    deletionAnimationsRef.current.delete(id)
  }

  // Снимок картинки/видео в том размере, в каком его видно на экране: из него потом
  // нарезаются песчинки. Чужой домен сделал бы canvas «грязным» — тогда снимка нет и
  // распад идёт обычным цветом.
  function mediaSnapshot(element: HTMLImageElement | HTMLVideoElement, width: number, height: number): string | null {
    if (width < 1 || height < 1) return null
    try {
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(width)
      canvas.height = Math.round(height)
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(element, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.72)
    } catch {
      return null
    }
  }

  function playMessageDeletionAnimation(id: string, row: HTMLElement | null) {
    if (!row || typeof row.animate !== 'function') return
    const animations: DeletionAnimation[] = []
    // Распад — чистая декорация: при просьбе убрать анимации сообщение просто гаснет и
    // сворачивается, без сотен разлетающихся частиц. Держим это ЗДЕСЬ, а не у вызывающего:
    // ветка удаления одна, и забыть про неё в новом месте было бы легко.
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    // Место под сообщением схлопываем к концу (когда осколки уже разлетелись).
    const rowH = row.getBoundingClientRect().height
    const bubble = row.querySelector<HTMLElement>('.ms-bubble')
    const circle = Boolean(bubble?.querySelector('.ms-video-circle'))
    const collapse: Keyframe[] = reduce
      ? [
          // Без осколков ждать нечего: гасим сразу и сворачиваем место.
          { maxHeight: `${rowH}px`, opacity: 1 },
          { maxHeight: `${rowH}px`, opacity: 0, offset: 0.4 },
          { maxHeight: '0px', marginTop: '-3px', opacity: 0 },
        ]
      : [
          { maxHeight: `${rowH}px` },
          { maxHeight: `${rowH}px`, offset: circle ? 0.8 : 0.72, easing: circle ? 'cubic-bezier(0.4, 0, 0.2, 1)' : 'linear' },
          { maxHeight: '0px', marginTop: '-3px' },
        ]
    animations.push(
      row.animate(collapse, {
        duration: DELETE_ANIMATION_MS,
        easing: circle && !reduce ? 'linear' : 'cubic-bezier(0.4, 0, 0.2, 1)',
        fill: 'forwards',
      })
    )
    if (!reduce && bubble && circle) {
      const effect = animateCircleDeletion(bubble, DELETE_ANIMATION_MS)
      if (effect) animations.push(effect)
      deletionAnimationsRef.current.set(id, animations)
      return
    }
    if (!reduce && bubble && bubble.offsetWidth > 0) {
      const parent = bubble.parentElement as HTMLElement
      if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative'
      const bw = bubble.offsetWidth
      const bh = bubble.offsetHeight
      const bx = bubble.offsetLeft
      const by = bubble.offsetTop
      const overlay = document.createElement('div')
      overlay.className = 'ms-shatter-overlay'
      overlay.style.cssText = `position:absolute;left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;pointer-events:none;z-index:5;`
      parent.appendChild(overlay)

      // Пузырь НЕ прячем сразу: «съедаем» его слева направо (clip с левого края), а песок
      // появляется на кромке разрушения. Так сообщение не превращается в песок мгновенно.
      const spread = DELETE_ANIMATION_MS * 0.62
      animations.push(
        bubble.animate(
          [{ clipPath: 'inset(0 0 0 0%)' }, { clipPath: 'inset(0 0 0 100%)' }],
          { duration: spread, easing: 'linear', fill: 'forwards' }
        )
      )

      // Песчинки: лёгкие div-квадратики цвета пузыря (не клоны — почти без нагрузки), мелкие,
      // с вариацией размера/яркости. Появляются по мере прохода кромки и улетают.
      // У пузыря со снимком заливки нет (от него остаётся только обводка), и песок такого
      // «цвета» был бы невидим — там песчинки берут свой кусок САМОЙ картинки. Кадр
      // снимаем в canvas заранее: пузырь исчезает раньше, чем осыпется песок, а у
      // зашифрованных вложений вместе с ним умирает и blob-ссылка на файл.
      const bubbleStyle = getComputedStyle(bubble)
      const grainColor = isTransparent(bubbleStyle.backgroundColor)
        ? isTransparent(bubbleStyle.borderTopColor)
          ? bubbleStyle.color
          : bubbleStyle.borderTopColor
        : bubbleStyle.backgroundColor
      const media = bubble.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
      const bubbleRect = bubble.getBoundingClientRect()
      const mediaRect = media?.getBoundingClientRect()
      const mediaShot = media && mediaRect ? mediaSnapshot(media, mediaRect.width, mediaRect.height) : null
      const mx = mediaRect ? mediaRect.left - bubbleRect.left : 0
      const my = mediaRect ? mediaRect.top - bubbleRect.top : 0
      const mw = mediaRect?.width ?? 0
      const mh = mediaRect?.height ?? 0
      const cols = Math.max(12, Math.min(46, Math.round(bw / 4)))
      const rows = Math.max(5, Math.min(16, Math.round(bh / 4)))
      const cw = bw / cols
      const ch = bh / rows
      const cell = Math.min(cw, ch)
      // Кадр держим ОДНОЙ строкой в переменной оверлея. Раньше data URL снимка попадал в
      // cssText каждой песчинки — сотни копий одного base64 (у крупного фото это десятки
      // мегабайт строк на одно удаление).
      if (mediaShot !== null) overlay.style.setProperty('--ms-grain-shot', `url(${mediaShot})`)
      const frag = document.createDocumentFragment()
      for (let cxi = 0; cxi < cols; cxi++) {
        for (let cyi = 0; cyi < rows; cyi++) {
          const size = Math.max(1.4, cell * (0.55 + Math.random() * 0.4))
          const gx = cxi * cw + (cw - size) / 2 + (Math.random() - 0.5) * 1.4
          const gy = cyi * ch + (ch - size) / 2 + (Math.random() - 0.5) * 1.4
          const grain = document.createElement('div')
          // Песчинка над картинкой несёт свой кусочек кадра, за её пределами (подпись,
          // цитата) — обычный цвет пузыря.
          const overMedia =
            mediaShot !== null && gx + size > mx && gx < mx + mw && gy + size > my && gy < my + mh
          const fill = overMedia
            ? `background-image:var(--ms-grain-shot);background-size:${mw}px ${mh}px;` +
              `background-position:${-(gx - mx)}px ${-(gy - my)}px;`
            : `background:${grainColor};`
          grain.style.cssText =
            `position:absolute;left:${gx}px;top:${gy}px;width:${size}px;height:${size}px;opacity:0;` +
            fill +
            `border-radius:1px;` +
            `filter:brightness(${(0.82 + Math.random() * 0.4).toFixed(2)});will-change:transform,opacity;`
          frag.appendChild(grain)
          // Момент осыпания столбца привязан к проходу кромки — слева направо.
          const delay = (cxi / cols) * spread + Math.random() * 55
          const dx = 6 + (Math.random() - 0.5) * 38
          const dy = -8 - Math.random() * 36
          const rot = (Math.random() - 0.5) * 60
          animations.push(
            grain.animate(
              [
                { transform: 'translate(0,0) rotate(0deg)', opacity: 0, offset: 0 },
                { transform: 'translate(0,0) rotate(0deg)', opacity: 1, offset: 0.16 },
                { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg)`, opacity: 0, offset: 1 },
              ],
              { duration: DELETE_ANIMATION_MS * 0.5, delay, easing: 'cubic-bezier(0.2, 0.5, 0.3, 1)', fill: 'both' }
            )
          )
        }
      }
      overlay.appendChild(frag)
    }
    deletionAnimationsRef.current.set(id, animations)
  }

  // Удаляем строку только после завершения CSS-анимации. Сам класс ставится React-состоянием
  // сразу после подтверждения, поэтому socket/API не могут «съесть» DOM до старта анимации.
  function clearMessageDeletion(id: string) {
    const timer = deletionTimersRef.current.get(id)
    if (timer !== undefined) window.clearTimeout(timer)
    deletionTimersRef.current.delete(id)
    fadingRef.current.delete(id)
    deletingMessageIdsRef.current.delete(id)
    const snapshot = deletionSnapshotsRef.current.get(id)
    deletionSnapshotsRef.current.delete(id)
    cancelMessageDeletionAnimation(id)
    const restoreRow = findMessageRow(id)
    restoreRow?.classList.remove('ms-deleting')
    // Откат распада: убираем оверлей-осколки и возвращаем видимость пузыря.
    restoreRow?.querySelector<HTMLElement>('.ms-shatter-overlay')?.remove()
    const restoreBubble = restoreRow?.querySelector<HTMLElement>('.ms-bubble')
    if (restoreBubble) restoreBubble.style.visibility = ''
    setDeletingMessageIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    // Если удаление не подтвердилось, откатываем возможную deletedAt-версию,
    // которую успел положить в state реконнект или история.
    if (snapshot && !snapshot.deletedAt) {
      setMessages((prev) => prev.map((message) => (message.id === id && message.deletedAt ? snapshot : message)))
    }
  }

  function fadeOutMessage(id: string) {
    if (fadingRef.current.has(id)) return
    const snapshot = getSnapshot(id)
    if (snapshot && !snapshot.deletedAt) deletionSnapshotsRef.current.set(id, snapshot)
    fadingRef.current.add(id)
    deletingMessageIdsRef.current.add(id)
    // Не ждём React commit: это закрывает окно между подтверждением удаления и первым
    // рендером, особенно заметное у уже загруженной старой переписки.
    const row = findMessageRow(id)
    row?.classList.add('ms-deleting')
    playMessageDeletionAnimation(id, row)
    setDeletingMessageIds((prev) => {
      if (prev.has(id)) return prev
      return new Set(prev).add(id)
    })

    const timer = window.setTimeout(() => {
      deletionTimersRef.current.delete(id)
      fadingRef.current.delete(id)
      deletingMessageIdsRef.current.delete(id)
      deletionSnapshotsRef.current.delete(id)
      deletionAnimationsRef.current.delete(id)
      setDeletingMessageIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setMessages((prev) => prev.filter((m) => m.id !== id))
    }, DELETE_ANIMATION_MS) // CSS/WAAPI-анимация + последний кадр
    deletionTimersRef.current.set(id, timer)
  }

  return {
    fadingRef,
    deletingMessageIdsRef,
    deletingMessageIds,
    setDeletingMessageIds,
    deletionTimersRef,
    deletionAnimationsRef,
    deletionSnapshotsRef,
    fadeOutMessage,
    clearMessageDeletion
  }
}
