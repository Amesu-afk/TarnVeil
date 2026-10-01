import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react'

interface HoldToRecordOptions {
  enabled: boolean
  recording: boolean
  scopeKey: string
  cancelTargetRef: RefObject<HTMLElement | null>
  onStart: (signal: AbortSignal) => Promise<boolean>
  onSend: () => void
  onCancel: () => void
  onToggle: () => void
}

interface RecordGesture {
  pointerId: number
  x: number
  y: number
  buttonCenterX: number
  phase: 'waiting' | 'starting' | 'recording' | 'locked' | 'failed'
  controller: AbortController
  timer?: ReturnType<typeof setTimeout>
  captureTarget: HTMLElement
}

function releaseCapture(gesture: RecordGesture) {
  try {
    if (gesture.captureTarget.hasPointerCapture?.(gesture.pointerId)) {
      gesture.captureTarget.releasePointerCapture(gesture.pointerId)
    }
  } catch {
    // The browser may already have released capture after pointerup/cancel.
  }
}

export function useHoldToRecord(options: HoldToRecordOptions) {
  const callbacksRef = useRef(options)
  useLayoutEffect(() => { callbacksRef.current = options }, [options])
  const gestureRef = useRef<RecordGesture | null>(null)
  const lockedSessionRef = useRef<RecordGesture | null>(null)
  const suppressClickRef = useRef(false)
  const [holding, setHolding] = useState(false)
  const [locked, setLocked] = useState(false)
  const [drag, setDrag] = useState({ offset: 0, progress: 0, cancelReady: false, lockProgress: 0 })

  useEffect(() => {
    if (options.recording) return
    const gesture = gestureRef.current
    // Manual send/cancel and the duration limit finish the same session.
    if (gesture?.phase === 'recording' || gesture?.phase === 'locked') {
      gestureRef.current = null
      gesture.controller.abort()
      releaseCapture(gesture)
      suppressClickRef.current = true
      setHolding(false)
      setDrag({ offset: 0, progress: 0, cancelReady: false, lockProgress: 0 })
    }
    lockedSessionRef.current = null
    setLocked(false)
  }, [options.recording])

  useEffect(() => {
    function getDrag(gesture: RecordGesture, event: globalThis.PointerEvent) {
      const target = callbacksRef.current.cancelTargetRef.current?.getBoundingClientRect()
      const dx = event.clientX - gesture.x
      // Lock belongs to the vertical lane above the button. Drifting upward
      // while dragging toward the trash must still mean cancellation.
      const lockProgress = Math.abs(dx) <= 48 ? Math.max(0, Math.min(1, (gesture.y - event.clientY - 12) / 68)) : 0
      if (!target || target.width <= 0 || target.height <= 0) return { offset: 0, progress: 0, cancelReady: false, lockProgress }
      // The button follows the horizontal track even if the finger drifts up or
      // down. Hit-test its projected position so cancellation matches the icon.
      const padding = 8
      const end = Math.min(0, target.left + target.width / 2 - gesture.buttonCenterX)
      const projectedOffset = Math.max(end, Math.min(0, event.clientX - gesture.x))
      const buttonCenterX = gesture.buttonCenterX + projectedOffset
      const cancelReady = end < 0 && buttonCenterX >= target.left - padding && buttonCenterX <= target.right + padding
      const offset = cancelReady ? end : projectedOffset
      return { offset, progress: end < 0 ? offset / end : 0, cancelReady, lockProgress: cancelReady ? 0 : lockProgress }
    }
    function resetDrag() {
      setHolding(false)
      setDrag({ offset: 0, progress: 0, cancelReady: false, lockProgress: 0 })
    }
    function lockRecording(gesture: RecordGesture) {
      gesture.phase = 'locked'
      lockedSessionRef.current = gesture
      setLocked(true)
      resetDrag()
    }
    function cancelGesture() {
      const gesture = gestureRef.current ?? lockedSessionRef.current
      if (!gesture) return
      gestureRef.current = null
      lockedSessionRef.current = null
      setLocked(false)
      clearTimeout(gesture.timer)
      gesture.controller.abort()
      releaseCapture(gesture)
      suppressClickRef.current = true
      resetDrag()
      if (gesture.phase === 'starting' || gesture.phase === 'recording' || gesture.phase === 'locked') callbacksRef.current.onCancel()
    }
    function onPointerUp(event: globalThis.PointerEvent) {
      const gesture = gestureRef.current
      if (!gesture || event.pointerId !== gesture.pointerId) return
      const finalDrag = getDrag(gesture, event)
      if (gesture.phase === 'recording' && finalDrag.lockProgress === 1) lockRecording(gesture)
      const cancelReady = gesture.phase === 'recording' && finalDrag.cancelReady
      gestureRef.current = null
      clearTimeout(gesture.timer)
      releaseCapture(gesture)
      suppressClickRef.current = true
      resetDrag()
      if (gesture.phase === 'waiting') {
        callbacksRef.current.onToggle()
      } else if (gesture.phase === 'recording') {
        if (cancelReady) {
          gesture.controller.abort()
          callbacksRef.current.onCancel()
        } else {
          callbacksRef.current.onSend()
        }
      } else if (gesture.phase === 'starting') {
        gesture.controller.abort()
        callbacksRef.current.onCancel()
      }
    }
    function onPointerMove(event: globalThis.PointerEvent) {
      const gesture = gestureRef.current
      if (!gesture || event.pointerId !== gesture.pointerId) return
      const dx = event.clientX - gesture.x
      const dy = event.clientY - gesture.y
      if (gesture.phase === 'waiting') {
        if (Math.hypot(dx, dy) > 12) cancelGesture()
      } else if (gesture.phase === 'starting' || gesture.phase === 'recording') {
        const nextDrag = getDrag(gesture, event)
        if (gesture.phase === 'recording' && nextDrag.lockProgress === 1) lockRecording(gesture)
        else setDrag(nextDrag)
      }
    }
    function onPointerCancel(event: globalThis.PointerEvent) {
      if (event.pointerId === gestureRef.current?.pointerId) cancelGesture()
    }
    function onVisibilityChange() {
      if (document.hidden) cancelGesture()
    }
    if (options.enabled) {
      // Finish even when the pointer leaves the button or its view changes.
      window.addEventListener('pointerup', onPointerUp, true)
      window.addEventListener('pointermove', onPointerMove, true)
      window.addEventListener('pointercancel', onPointerCancel, true)
      window.addEventListener('blur', cancelGesture)
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('blur', cancelGesture)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancelGesture()
    }
  }, [options.enabled, options.scopeKey])

  function onPointerDown(event: PointerEvent<HTMLButtonElement>, record = true) {
    if (!options.enabled || event.button !== 0 || event.isPrimary === false || gestureRef.current) return
    suppressClickRef.current = false
    if (!record || lockedSessionRef.current) return
    // Capture on the form: it stays mounted when the recording bar appears.
    const captureTarget = event.currentTarget.form ?? event.currentTarget
    const buttonBounds = event.currentTarget.getBoundingClientRect()
    const gesture: RecordGesture = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      buttonCenterX: buttonBounds.width > 0 ? buttonBounds.left + buttonBounds.width / 2 : event.clientX,
      phase: 'waiting',
      controller: new AbortController(),
      captureTarget,
    }
    gestureRef.current = gesture
    try { captureTarget.setPointerCapture?.(event.pointerId) } catch { /* capture is optional */ }
    gesture.timer = setTimeout(() => {
      if (gestureRef.current !== gesture) return
      gesture.phase = 'starting'
      suppressClickRef.current = true
      setHolding(true)
      void callbacksRef.current.onStart(gesture.controller.signal).then((started) => {
        if (gestureRef.current !== gesture || gesture.controller.signal.aborted) return
        gesture.phase = started ? 'recording' : 'failed'
        if (!started) setHolding(false)
      }).catch(() => {
        if (gestureRef.current !== gesture) return
        gesture.phase = 'failed'
        gesture.controller.abort()
        callbacksRef.current.onCancel()
        setHolding(false)
      })
    }, 300)
  }

  function onClick(event: MouseEvent<HTMLButtonElement>, toggle = true) {
    if (!options.enabled) return true
    if ((suppressClickRef.current && event.detail !== 0) || gestureRef.current) {
      suppressClickRef.current = false
      event.preventDefault()
      return false
    }
    suppressClickRef.current = false
    // Keyboard and assistive-technology activation have no pointer gesture.
    if (toggle && !lockedSessionRef.current) callbacksRef.current.onToggle()
    return true
  }

  return { holding, locked, lockProgress: drag.lockProgress, dragOffset: drag.offset, dragProgress: drag.progress, cancelReady: drag.cancelReady, onPointerDown, onClick }
}
