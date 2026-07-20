import { Capacitor, registerPlugin } from '@capacitor/core'

interface CallAudioPlugin {
  start(): Promise<{ proximityAvailable: boolean }>
  stop(): Promise<void>
}

const CallAudio = registerPlugin<CallAudioPlugin>('CallAudio')

// Android включает аппаратный эходав в момент создания AudioRecord и привязывает
// его к разговорному потоку. Если микрофон захватить раньше, чем система перешла
// в MODE_IN_COMMUNICATION, дорожка останется без эходава — динамик будет заходить
// обратно в микрофон. Поэтому держим последнее переключение режима и даём
// захвату микрофона дождаться его через whenNativeCallAudioReady().
let pending: Promise<void> = Promise.resolve()

export async function setNativeCallAudioActive(active: boolean): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return
  const previous = pending
  pending = (async () => {
    // Переключения режима нельзя обгонять друг друга: stop() посреди start()
    // оставил бы систему в разговорном режиме после завершения звонка.
    await previous.catch(() => {})
    try {
      if (active) await CallAudio.start()
      else await CallAudio.stop()
    } catch (error) {
      console.warn('Не удалось переключить аудиорежим звонка Android', error)
    }
  })()
  await pending
}

// Разрешается, когда системный аудиорежим уже применён (или сразу — вне Android).
export function whenNativeCallAudioReady(): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return Promise.resolve()
  return pending.catch(() => {})
}
