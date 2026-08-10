// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { useWelcomeSetup } from './useWelcome'
import { markRecoveryCodeSaved, markRecoveryCodeShown } from '../lib/crypto/recoveryCodeSaved'

// Шаг «сохраните код восстановления» и карточка-предупреждение на экране первого входа.
// Это единственный шаг знакомства, который нельзя доделать задним числом: когда пароль
// уже забыт, поздно и заводить код, и закреплять гостевой аккаунт.

let mockUser: { id: string; username: string; isGuest?: boolean } = {
  id: 'user-1',
  username: 'alice',
}
let recoveryWrapper: string | null = 'wrapped-key'

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: mockUser, token: 'test-token' }),
}))

vi.mock('../lib/net/api', () => ({
  api: { keysMe: async () => ({ recoveryEncPrivKey: recoveryWrapper }) },
}))

function Probe() {
  const { alert, recoveryStep } = useWelcomeSetup()
  return (
    <>
      <span data-testid="card">{alert ? alert.cta : 'нет карточки'}</span>
      <span data-testid="step">
        {recoveryStep ? (recoveryStep.done ? 'шаг сделан' : 'шаг не сделан') : 'шага нет'}
      </span>
    </>
  )
}

const card = () => screen.getByTestId('card').textContent
const step = () => screen.getByTestId('step').textContent

describe('шаг «сохраните код восстановления»', () => {
  beforeEach(() => {
    localStorage.clear()
    mockUser = { id: 'user-1', username: 'alice' }
    recoveryWrapper = 'wrapped-key'
  })
  afterEach(cleanup)

  it('гостю шага нет — ему предлагают закрепить аккаунт', async () => {
    // Терять гостю пока нечего: пароля у него ещё не существует, а вместе с
    // устройством пропадает сам аккаунт, а не только доступ к переписке.
    mockUser.isGuest = true
    render(<Probe />)
    await waitFor(() => expect(card()).toBe('Сохранить аккаунт'))
    expect(step()).toBe('шага нет')
  })

  it('кода нет вовсе — шаг не сделан', async () => {
    recoveryWrapper = null
    render(<Probe />)
    await waitFor(() => expect(step()).toBe('шаг не сделан'))
    expect(card()).toBe('нет карточки')
  })

  it('код показали, а человек прошёл мимо — шаг не сделан', async () => {
    // С 2.3.2 код выдаётся сам при входе, поэтому обёртка на сервере есть ВСЕГДА,
    // и по ней не отличить записавшего от прожавшего «Я сохранил код» не глядя.
    markRecoveryCodeShown('user-1')
    render(<Probe />)
    await waitFor(() => expect(step()).toBe('шаг не сделан'))
  })

  it('скачал или скопировал — шаг сделан', async () => {
    markRecoveryCodeShown('user-1')
    markRecoveryCodeSaved('user-1')
    render(<Probe />)
    await waitFor(() => expect(step()).toBe('шаг сделан'))
  })

  it('на устройстве, которое код не показывало, шаг считается сделанным', async () => {
    // Самое важное. Невыполненный шаг ведёт к выпуску НОВОГО кода, а он обесценивает
    // прежний. Здесь неизвестно, сохранил человек код или нет, и подтолкнуть его
    // выбросить рабочий код было бы хуже, чем промолчать.
    render(<Probe />)
    await waitFor(() => expect(card()).toBe('нет карточки'))
    expect(step()).toBe('шаг сделан')
  })

  it('пока ответ сервера не пришёл, шаг не мигает из невыполненного в выполненный', () => {
    render(<Probe />)
    expect(step()).toBe('шаг сделан')
  })
})
