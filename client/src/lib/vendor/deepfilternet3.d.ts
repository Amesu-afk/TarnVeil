// Типы к вендоренному deepfilternet3.js — описан ТОЛЬКО то, чем пользуемся.
// Обёртки под LiveKit (DeepFilterNoiseFilterProcessor) намеренно не объявлены: LiveKit
// из проекта вырезан, а в рантайме вендорного файла ссылок на него нет.

export interface AssetConfig {
  /** База для ассетов. Мы раздаём их со своего origin, чтобы не ходить на чужой CDN. */
  cdnUrl?: string
}

export interface DeepFilterNet3ProcessorConfig {
  sampleRate?: number
  /** Предел ослабления шума в дБ (0 — байпас, 50 — минус 50 дБ). Проверено замером. */
  noiseReductionLevel?: number
  assetConfig?: AssetConfig
}

export declare class DeepFilterNet3Core {
  constructor(config?: DeepFilterNet3ProcessorConfig)
  /** Качает wasm и модель, компилирует WebAssembly.Module. Бросает, если не вышло. */
  initialize(): Promise<void>
  createAudioWorkletNode(audioContext: BaseAudioContext): Promise<AudioWorkletNode>
  setSuppressionLevel(level: number): void
  destroy(): void
  isReady(): boolean
}
