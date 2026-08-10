import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

// Общие «часы» приложения: одно тикающее значение времени на всех, кому нужны
// относительные подписи — «был 3 минуты назад», «событие вот-вот начнётся».
//
// Зачем отдельный контекст, а не поле в AppData. Тик — это изменение состояния,
// и в AppData он перерисовывал ВСЁ приложение раз в 30 секунд: провайдер отдаёт
// 41 компоненту один объект, и любое его состояние трогает их все. Относительное
// время при этом нужно девяти из них. Здесь тикает отдельно, и на тик реагируют
// только подписчики useClock — остальные о нём не знают.
//
// Тикать чаще незачем: подписи всё равно огрублены до минут.
const TICK_MS = 30_000

const ClockContext = createContext<number>(Date.now())

export function ClockProvider({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick, TICK_MS)
    // Пока вкладка в фоне, браузер придерживает таймеры — вернувшись, можно увидеть
    // подпись получасовой давности. Поэтому на возврат обновляемся сразу, не дожидаясь
    // следующего тика.
    const onVisible = () => {
      if (!document.hidden) tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return <ClockContext.Provider value={now}>{children}</ClockContext.Provider>
}

// Текущее время, обновляемое раз в 30 секунд. Компонент, вызвавший этот хук,
// подписывается на тик — а значит, будет перерисовываться раз в полминуты.
// Не звать там, где относительное время не показывается.
export function useClock(): number {
  return useContext(ClockContext)
}
