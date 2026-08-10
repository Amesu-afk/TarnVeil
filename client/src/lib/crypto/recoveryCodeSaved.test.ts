// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  markRecoveryCodeSaved,
  markRecoveryCodeShown,
  recoveryCodeState,
} from './recoveryCodeSaved'

describe('отметка о сохранении кода восстановления', () => {
  beforeEach(() => localStorage.clear())

  it('на чужом устройстве отметки нет — и напоминать там нечего', () => {
    // Ключевой случай. Напоминание ведёт к выпуску НОВОГО кода, а он обесценивает
    // прежний. Устройство, которое код не показывало, не знает, сохранил человек его
    // или нет, — и обязано промолчать, иначе уговорит выбросить рабочий код.
    expect(recoveryCodeState('user-1')).toBeNull()
  })

  it('показали и прошли мимо — это и есть повод напомнить', () => {
    markRecoveryCodeShown('user-1')
    expect(recoveryCodeState('user-1')).toBe('skipped')
  })

  it('скачал или скопировал — напоминание снимается', () => {
    markRecoveryCodeShown('user-1')
    markRecoveryCodeSaved('user-1')
    expect(recoveryCodeState('user-1')).toBe('saved')
  })

  it('повторный показ не затирает уже сохранённое', () => {
    markRecoveryCodeSaved('user-1')
    markRecoveryCodeShown('user-1')
    expect(recoveryCodeState('user-1')).toBe('saved')
  })

  it('отметки разных пользователей не путаются на общем устройстве', () => {
    markRecoveryCodeSaved('user-1')
    markRecoveryCodeShown('user-2')
    expect(recoveryCodeState('user-1')).toBe('saved')
    expect(recoveryCodeState('user-2')).toBe('skipped')
    expect(recoveryCodeState('user-3')).toBeNull()
  })

  it('мусор в хранилище читается как «сведений нет», а не как повод напомнить', () => {
    localStorage.setItem('tarnveil.recoveryCode.user-1', 'что-то не то')
    expect(recoveryCodeState('user-1')).toBeNull()
  })

  it('недоступное хранилище не роняет экран', () => {
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('приватный режим')
      },
    })
    try {
      expect(() => markRecoveryCodeShown('user-1')).not.toThrow()
      expect(() => markRecoveryCodeSaved('user-1')).not.toThrow()
      expect(recoveryCodeState('user-1')).toBeNull()
    } finally {
      if (real) Object.defineProperty(window, 'localStorage', real)
    }
  })
})
