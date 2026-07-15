import { Capacitor, registerPlugin } from '@capacitor/core'

interface CallAudioPlugin {
  start(): Promise<{ proximityAvailable: boolean }>
  stop(): Promise<void>
}

const CallAudio = registerPlugin<CallAudioPlugin>('CallAudio')

export async function setNativeCallAudioActive(active: boolean): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return
  try {
    if (active) await CallAudio.start()
    else await CallAudio.stop()
  } catch (error) {
    console.warn('Не удалось переключить аудиорежим звонка Android', error)
  }
}
