import { useEffect, useState, type ReactNode } from 'react'
import Modal from './Modal'
import './dialogs.css'

export interface ConfirmOptions {
  title: string
  message?: string
  confirmLabel?: string
  // null — только подтверждение, без кнопки отмены (уведомление).
  cancelLabel?: string | null
  danger?: boolean
}

export interface PromptOptions extends ConfirmOptions {
  label?: string
  placeholder?: string
  defaultValue?: string
}

type Pending =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void }

// Императивный API вместо хука: диалог нужен и из провайдеров (VoiceProvider),
// и из обычных функций. Без смонтированного DialogProvider (тесты, ранние экраны)
// честно падаем на нативный confirm/prompt, который тесты уже подменяют.
let enqueueHandler: ((item: Pending) => void) | null = null

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (!enqueueHandler) return Promise.resolve(window.confirm([options.title, options.message].filter(Boolean).join('\n')))
  return new Promise<boolean>((resolve) => enqueueHandler?.({ kind: 'confirm', options, resolve }))
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  if (!enqueueHandler) {
    return Promise.resolve(
      window.prompt([options.title, options.message].filter(Boolean).join('\n'), options.defaultValue ?? '')
    )
  }
  return new Promise<string | null>((resolve) => enqueueHandler?.({ kind: 'prompt', options, resolve }))
}

// Уведомление без выбора: заменяет alert.
export function notifyDialog(message: string): void {
  void confirmDialog({ title: message, confirmLabel: 'Понятно', cancelLabel: null })
}

export function reportErrorDialog(error: unknown): void {
  notifyDialog(error instanceof Error ? error.message : 'Ошибка')
}

// Стилизованные alert/confirm/prompt с очередью: параллельные запросы не теряют ответ.
export function DialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Pending[]>([])
  const [value, setValue] = useState('')
  const current = queue[0] ?? null

  useEffect(() => {
    // setQueue стабилен, поэтому подписка живёт весь срок монтирования.
    enqueueHandler = (item) => setQueue((prev) => [...prev, item])
    return () => {
      enqueueHandler = null
    }
  }, [])

  useEffect(() => {
    if (current?.kind === 'prompt') setValue(current.options.defaultValue ?? '')
  }, [current])

  function finish(result: boolean | string | null): void {
    if (!current) return
    if (current.kind === 'confirm') current.resolve(Boolean(result))
    else current.resolve(typeof result === 'string' ? result : null)
    setQueue((prev) => prev.slice(1))
  }

  return (
    <>
      {children}
      {current && (
        <Modal
          title={current.options.title}
          onClose={() => finish(current.kind === 'prompt' ? null : false)}
          portal
          width={440}
          showCloseButton={false}
        >
          {current.options.message && <p className="ui-dialog-text">{current.options.message}</p>}
          {current.kind === 'prompt' && (
            <>
              {current.options.label && <label className="ui-dialog-label" htmlFor="ui-dialog-input">{current.options.label}</label>}
              <input
                id="ui-dialog-input"
                className="ui-dialog-input"
                value={value}
                placeholder={current.options.placeholder}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    finish(value)
                  }
                }}
              />
            </>
          )}
          <div className="ui-dialog-actions">
            {current.options.cancelLabel !== null && (
              <button type="button" className="ui-dialog-cancel" onClick={() => finish(current.kind === 'prompt' ? null : false)}>
                {current.options.cancelLabel ?? 'Отмена'}
              </button>
            )}
            <button
              type="button"
              className={`ui-dialog-confirm${current.options.danger ? ' danger' : ''}`}
              onClick={() => finish(current.kind === 'prompt' ? value : true)}
            >
              {current.options.confirmLabel ?? 'Подтвердить'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
