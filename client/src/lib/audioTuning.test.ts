import { describe, expect, it } from 'vitest'
import {
  asError,
  cameraConstraints,
  mediaConstraints,
  sameSet,
  standardDeviation,
  type AudioProcessingOptions,
} from './audioTuning'

const off: AudioProcessingOptions = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
}

describe('standardDeviation как признак акустической заводки', () => {
  // Пороги детектора из tarnMediaTransport: окно 10 отсчётов, «залипло у потолка»
  // при уровне ≥ 0.85 и разбросе ≤ 0.03.
  const STEADINESS = 0.03
  const LEVEL = 0.85

  it('на ровном сигнале даёт ноль', () => {
    expect(standardDeviation([0.9, 0.9, 0.9, 0.9])).toBe(0)
  })

  it('признаёт заводкой почти ровный уровень у потолка', () => {
    const feedback = [0.95, 0.96, 0.95, 0.97, 0.96, 0.95, 0.96, 0.97, 0.96, 0.95]
    expect(Math.min(...feedback)).toBeGreaterThanOrEqual(LEVEL)
    expect(standardDeviation(feedback)).toBeLessThanOrEqual(STEADINESS)
  })

  // Речь всегда колеблется — по этому признаку громкий разговор не глушится как вой.
  it('не признаёт заводкой громкую речь', () => {
    const speech = [0.9, 0.35, 0.95, 0.2, 0.88, 0.4, 0.92, 0.15, 0.87, 0.5]
    expect(standardDeviation(speech)).toBeGreaterThan(STEADINESS)
  })

  // Одиночный выброс не должен выглядеть как ровный сигнал: именно поэтому берётся
  // СКО, а не размах пик-к-пику.
  it('реагирует на одиночный выброс внутри ровного окна', () => {
    const withSpike = [0.95, 0.95, 0.95, 0.95, 0.2, 0.95, 0.95, 0.95, 0.95, 0.95]
    expect(standardDeviation(withSpike)).toBeGreaterThan(STEADINESS)
  })

  it('считает разброс верно на известном примере', () => {
    // среднее 3, отклонения ±1 и ±2 → СКО = sqrt(10/5) ≈ 1.414
    expect(standardDeviation([1, 2, 3, 4, 5])).toBeCloseTo(Math.sqrt(2), 10)
  })
})

describe('mediaConstraints', () => {
  it('передаёт пользовательские настройки обработки как есть', () => {
    const constraints = mediaConstraints(undefined, {
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    })
    expect(constraints.echoCancellation).toBe(true)
    expect(constraints.noiseSuppression).toBe(false)
    expect(constraints.autoGainControl).toBe(true)
  })

  // Ключевое для телефона: выключенная пользователем обработка означает эхо у
  // собеседника, поэтому на этом пути её включают принудительно.
  it('принудительный режим перекрывает все выключенные настройки', () => {
    const constraints = mediaConstraints(undefined, off, true)
    expect(constraints.echoCancellation).toBe(true)
    expect(constraints.noiseSuppression).toBe(true)
    expect(constraints.autoGainControl).toBe(true)
  })

  it('без принудительного режима выключенное остаётся выключенным', () => {
    const constraints = mediaConstraints(undefined, off, false)
    expect(constraints.echoCancellation).toBe(false)
  })

  it('запрашивает конкретное устройство только когда оно выбрано', () => {
    expect(mediaConstraints('mic-1', off).deviceId).toEqual({ exact: 'mic-1' })
    expect('deviceId' in mediaConstraints(undefined, off)).toBe(false)
    // Пустая строка — это «устройство не выбрано», а не устройство с пустым id.
    expect('deviceId' in mediaConstraints('', off)).toBe(false)
  })
})

describe('cameraConstraints', () => {
  it('просит 720p и не больше 30 кадров', () => {
    const constraints = cameraConstraints()
    expect(constraints.width).toEqual({ ideal: 1280 })
    expect(constraints.height).toEqual({ ideal: 720 })
    expect(constraints.frameRate).toEqual({ ideal: 30, max: 30 })
  })

  it('запрашивает конкретную камеру только когда она выбрана', () => {
    expect(cameraConstraints('cam-1').deviceId).toEqual({ exact: 'cam-1' })
    expect('deviceId' in cameraConstraints()).toBe(false)
  })
})

describe('sameSet', () => {
  it('сравнивает по составу, а не по порядку', () => {
    expect(sameSet(new Set(['a', 'b']), new Set(['b', 'a']))).toBe(true)
  })

  it('различает разный состав и размер', () => {
    expect(sameSet(new Set(['a']), new Set(['b']))).toBe(false)
    expect(sameSet(new Set(['a']), new Set(['a', 'b']))).toBe(false)
    expect(sameSet(new Set(['a', 'b']), new Set(['a']))).toBe(false)
  })

  it('два пустых набора одинаковы', () => {
    expect(sameSet(new Set(), new Set())).toBe(true)
  })
})

describe('asError', () => {
  it('пропускает настоящую ошибку без подмены', () => {
    const original = new Error('исходная')
    expect(asError(original, 'запасная')).toBe(original)
  })

  it('заворачивает не-ошибку в запасное сообщение', () => {
    expect(asError('строка', 'запасная').message).toBe('запасная')
    expect(asError(undefined, 'запасная').message).toBe('запасная')
    expect(asError({ code: 500 }, 'запасная').message).toBe('запасная')
  })
})
