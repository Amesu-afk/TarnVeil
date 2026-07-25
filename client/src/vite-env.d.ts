/// <reference types="vite/client" />

// Подставляется на сборке из client/package.json (см. define в vite.config.ts).
declare const __APP_VERSION__: string

// Синхронная сборка RNNoise (wasm внутри JS) — типов пакет не поставляет.
// Возвращает emscripten-модуль; точная форма описана в rnnoiseWorklet.ts.
declare module '@jitsi/rnnoise-wasm/dist/rnnoise-sync' {
  const createRNNWasmModuleSync: () => unknown
  export default createRNNWasmModuleSync
}
