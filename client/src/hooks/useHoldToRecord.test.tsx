// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useHoldToRecord } from './useHoldToRecord'

function handlers() {
  return {
    onStart: vi.fn(async (_signal: AbortSignal) => true),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onToggle: vi.fn(),
  }
}
type Handlers = ReturnType<typeof handlers>

function Composer({ callbacks, enabled = true, scopeKey = 'chat-1' }: {
  callbacks: Handlers
  enabled?: boolean
  scopeKey?: string
}) {
  const [recording, setRecording] = useState(false)
  const cancelTargetRef = useRef<HTMLButtonElement>(null)
  const gesture = useHoldToRecord({
    ...callbacks,
    enabled,
    recording,
    scopeKey,
    cancelTargetRef,
    onStart: async (signal) => {
      const started = await callbacks.onStart(signal)
      if (started && !signal.aborted) setRecording(true)
      return started
    },
    onSend: () => { callbacks.onSend(); setRecording(false) },
    onCancel: () => { callbacks.onCancel(); setRecording(false) },
  })
  return (
    <form aria-label="composer">
      <button type="button" ref={cancelTargetRef} data-record-cancel-target onClick={() => { callbacks.onCancel(); setRecording(false) }}>trash</button>
      {recording ? <span>recording</span> : (
        <button type="button" onPointerDown={gesture.onPointerDown} onClick={gesture.onClick}>record</button>
      )}
      {gesture.locked && <button type="button" onClick={() => { callbacks.onSend(); setRecording(false) }}>send locked</button>}
      <output data-offset={gesture.dragOffset} data-ready={gesture.cancelReady} data-locked={gesture.locked} data-lock-progress={gesture.lockProgress}>{gesture.holding ? 'holding' : 'idle'}</output>
    </form>
  )
}

function pointer(target: Window | Element, type: string, values: Record<string, number | boolean> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX: 200, clientY: 100 }, values)
  fireEvent(target, event)
}
async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
function draw(callbacks = handlers()) {
  const view = render(<Composer callbacks={callbacks} />)
  return { callbacks, view, button: screen.getByRole('button', { name: 'record' }) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-record-cancel-target') ? new DOMRect(20, 80, 40, 40) : new DOMRect(180, 80, 40, 40)
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('tap to switch, hold to record', () => {
  it('locks on an upward swipe and keeps recording after release until manual send', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 15 })
    expect(document.querySelector('output')?.getAttribute('data-locked')).toBe('true')
    pointer(window, 'pointerup', { clientY: 15 })
    pointer(window, 'pointerup', { clientY: 15 })
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(callbacks.onCancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'send locked' }))
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
    expect(document.querySelector('output')?.getAttribute('data-locked')).toBe('false')
  })

  it('locks from the final pointer position even without a move event', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointerup', { clientY: 10 })
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(document.querySelector('output')?.getAttribute('data-locked')).toBe('true')
  })

  it('does not lock on small vertical drift or above the trash', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 45 })
    expect(document.querySelector('output')?.getAttribute('data-locked')).toBe('false')
    pointer(window, 'pointermove', { clientX: 40, clientY: -20 })
    pointer(window, 'pointerup', { clientX: 40, clientY: -20 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(document.querySelector('output')?.getAttribute('data-locked')).toBe('false')
  })

  it.each(['blur', 'unmount', 'trash'])('cancels a locked recording on %s', async (reason) => {
    const { callbacks, button, view } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 10 })
    pointer(window, 'pointerup', { clientY: 10 })
    if (reason === 'unmount') view.unmount()
    else if (reason === 'blur') fireEvent(window, new Event('blur'))
    else fireEvent.click(screen.getByRole('button', { name: 'trash' }))
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('switches once on a short tap without requesting recording', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(100)
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    await advance(500)
    expect(callbacks.onToggle).toHaveBeenCalledTimes(1)
    expect(callbacks.onStart).not.toHaveBeenCalled()
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('supports keyboard and assistive activation without starting recording', () => {
    const { callbacks, button } = draw()
    fireEvent.click(button, { detail: 0 })
    expect(callbacks.onToggle).toHaveBeenCalledTimes(1)
    expect(callbacks.onStart).not.toHaveBeenCalled()
  })

  it('starts only after holding, and sends on release after the button is replaced', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(299)
    expect(callbacks.onStart).not.toHaveBeenCalled()
    await advance(1)
    expect(callbacks.onStart).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'record' })).toBeNull()
    pointer(window, 'pointerup')
    fireEvent.click(screen.getByRole('button', { name: 'record' }), { detail: 1 })
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })

  it('aborts a permission request released before recording starts', async () => {
    let resolve!: (started: boolean) => void
    const callbacks = handlers()
    callbacks.onStart.mockImplementation(() => new Promise<boolean>((finish) => { resolve = finish }))
    const { button } = draw(callbacks)
    pointer(button, 'pointerdown')
    await advance(300)
    const signal = callbacks.onStart.mock.calls[0][0]
    pointer(window, 'pointerup')
    expect(signal.aborted).toBe(true)
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    await act(async () => { resolve(true) })
    expect(screen.queryByText('recording')).toBeNull()
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })

  it('cancels only on release over the trash and suppresses the subsequent click', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 40 })
    expect(callbacks.onCancel).not.toHaveBeenCalled()
    expect(screen.getByRole('status').dataset.ready).toBe('true')
    expect(screen.getByRole('status').dataset.offset).toBe('-160')
    pointer(window, 'pointerup', { clientX: 40 })
    fireEvent.click(screen.getByRole('button', { name: 'record' }), { detail: 1 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })

  it('keeps recording after a short left swipe that has not reached the trash', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 120 })
    expect(screen.getByRole('status').dataset.offset).toBe('-80')
    expect(screen.getByRole('status').dataset.ready).toBe('false')
    expect(callbacks.onCancel).not.toHaveBeenCalled()
    pointer(window, 'pointerup', { clientX: 120 })
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
  })

  it('checks the release position even without a final pointermove', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointerup', { clientX: 40 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it.each([50, 150])('cancels when the icon reaches the trash with the finger at y=%s', async (clientY) => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 40, clientY })
    expect(screen.getByRole('status').dataset.ready).toBe('true')
    expect(screen.getByRole('status').dataset.offset).toBe('-160')
    pointer(window, 'pointerup', { clientX: 40, clientY })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('keeps the trash armed when the finger drifts vertically after reaching it', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 40 })
    pointer(window, 'pointermove', { clientX: 40, clientY: 150 })
    expect(screen.getByRole('status').dataset.ready).toBe('true')
    pointer(window, 'pointerup', { clientX: 40, clientY: 160 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('uses the icon position when the finger initially presses the button off-center', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown', { clientX: 218 })
    await advance(300)
    pointer(window, 'pointermove', { clientX: 80, clientY: 150 })
    expect(screen.getByRole('status').dataset.ready).toBe('true')
    pointer(window, 'pointerup', { clientX: 80, clientY: 150 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('cancels when the finger passes the trash but the icon stays at the track end', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 0, clientY: 150 })
    expect(screen.getByRole('status').dataset.ready).toBe('true')
    expect(screen.getByRole('status').dataset.offset).toBe('-160')
    pointer(window, 'pointerup', { clientX: 0, clientY: 150 })
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('does not arm the trash on vertical drift before the icon has reached it', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 120, clientY: 150 })
    expect(screen.getByRole('status').dataset.ready).toBe('false')
    pointer(window, 'pointerup', { clientX: 120, clientY: 150 })
    expect(callbacks.onCancel).not.toHaveBeenCalled()
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
  })

  it('lets the user return from the trash to continue recording', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 40 })
    pointer(window, 'pointermove', { clientX: 200 })
    expect(screen.getByRole('status').dataset.ready).toBe('false')
    expect(screen.getByRole('status').dataset.offset).toBe('0')
    expect(callbacks.onCancel).not.toHaveBeenCalled()
    pointer(window, 'pointerup')
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
  })

  it('does not treat a drag before the hold threshold as a tap', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    pointer(window, 'pointermove', { clientY: 120 })
    await advance(500)
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    expect(callbacks.onStart).not.toHaveBeenCalled()
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })

  it('cancels interrupted gestures and allows the next tap', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointercancel')
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    const nextButton = screen.getByRole('button', { name: 'record' })
    pointer(nextButton, 'pointerdown')
    pointer(window, 'pointerup')
    fireEvent.click(nextButton, { detail: 1 })
    expect(callbacks.onToggle).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('cancels when switching chats or leaving the page', async () => {
    const { callbacks, button, view } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    view.rerender(<Composer callbacks={callbacks} scopeKey="chat-2" />)
    pointer(window, 'pointerup')
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onStart.mock.calls[0][0].aborted).toBe(true)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    pointer(screen.getByRole('button', { name: 'record' }), 'pointerdown')
    await advance(300)
    view.unmount()
    expect(callbacks.onCancel).toHaveBeenCalledTimes(2)
  })

  it('cancels when the browser loses focus', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    await advance(300)
    fireEvent(window, new Event('blur'))
    pointer(window, 'pointerup')
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).not.toHaveBeenCalled()
  })

  it('ignores other fingers while the original pointer is held', async () => {
    const { callbacks, button } = draw()
    pointer(button, 'pointerdown')
    pointer(button, 'pointerdown', { pointerId: 2, isPrimary: false })
    await advance(300)
    pointer(window, 'pointermove', { pointerId: 2, clientX: 40 })
    expect(screen.getByRole('status').dataset.ready).toBe('false')
    pointer(window, 'pointerup', { pointerId: 2 })
    expect(callbacks.onSend).not.toHaveBeenCalled()
    pointer(window, 'pointerup')
    expect(callbacks.onStart).toHaveBeenCalledTimes(1)
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
  })

  it('does not send or toggle after capture fails', async () => {
    const callbacks = handlers()
    callbacks.onStart.mockResolvedValue(false)
    const { button } = draw(callbacks)
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    expect(callbacks.onSend).not.toHaveBeenCalled()
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })

  it('does not intercept desktop clicks', async () => {
    const callbacks = handlers()
    render(<Composer callbacks={callbacks} enabled={false} />)
    const button = screen.getByRole('button', { name: 'record' })
    pointer(button, 'pointerdown')
    await advance(500)
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    expect(callbacks.onStart).not.toHaveBeenCalled()
    expect(callbacks.onToggle).not.toHaveBeenCalled()
  })
})
