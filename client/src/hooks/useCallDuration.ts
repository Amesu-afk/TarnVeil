import { useEffect, useState } from 'react'

// Длительность звонка в секундах по моменту старта. Вынесено из VoiceProvider:
// раньше секундный setInterval жил в провайдере и перерисовывал всех потребителей
// голосового контекста — включая открытую переписку и список диалогов.
export function useCallDuration(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!startedAt) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  if (!startedAt) return 0
  return Math.max(0, Math.floor((now - startedAt) / 1000))
}
