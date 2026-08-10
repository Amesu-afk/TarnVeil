// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { ClockProvider, useClock } from './Clock'

// Часы вынесены из AppData ради одного: тик раз в 30 секунд не должен перерисовывать
// всё приложение. AppData отдаёт один объект 40+ компонентам, и тик внутри него трогал
// их все, хотя относительное время показывают девять. Здесь проверяется и то, что
// часы идут, и то, что мимо подписчиков они не задевают никого.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function Subscribed({ onRender }: { onRender: () => void }) {
  useClock()
  onRender()
  return null
}

function NotSubscribed({ onRender }: { onRender: () => void }) {
  onRender()
  return null
}

describe('часы приложения', () => {
  it('тикают сами, без каких-либо действий пользователя', () => {
    vi.useFakeTimers()
    const seen: number[] = []

    function Probe() {
      seen.push(useClock())
      return null
    }
    render(
      <ClockProvider>
        <Probe />
      </ClockProvider>
    )

    expect(seen).toHaveLength(1)
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(seen).toHaveLength(2)
    expect(seen[1]).toBeGreaterThan(seen[0])
  })

  it('не перерисовывает того, кто на них не подписан', () => {
    vi.useFakeTimers()
    const subscribed = vi.fn()
    const notSubscribed = vi.fn()

    render(
      <ClockProvider>
        <Subscribed onRender={subscribed} />
        <NotSubscribed onRender={notSubscribed} />
      </ClockProvider>
    )

    expect(subscribed).toHaveBeenCalledTimes(1)
    expect(notSubscribed).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(30_000)
    })

    // Ради этой строки всё и делалось: тик задел только подписчика.
    expect(subscribed).toHaveBeenCalledTimes(2)
    expect(notSubscribed).toHaveBeenCalledTimes(1)
  })

  it('обновляется сразу при возврате на вкладку, не дожидаясь следующего тика', () => {
    vi.useFakeTimers()
    const seen: number[] = []

    function Probe() {
      seen.push(useClock())
      return null
    }
    render(
      <ClockProvider>
        <Probe />
      </ClockProvider>
    )
    expect(seen).toHaveLength(1)

    // Пока вкладка в фоне, браузер придерживает таймеры: вернувшись через полчаса,
    // без этого можно было бы увидеть подпись получасовой давности.
    act(() => {
      vi.advanceTimersByTime(5_000)
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(seen.length).toBeGreaterThan(1)
  })
})
