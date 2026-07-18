import { isTauri } from '@tauri-apps/api/core'

// Keep shell detection in one place while Electron and Tauri coexist.
// Tauri uses its own secure custom protocol, so checking for file: is not enough.
export const IS_TAURI = typeof window !== 'undefined' && isTauri()

export const IS_ELECTRON =
  typeof window !== 'undefined' &&
  (!!(window as Window & { electronSafeStorage?: unknown }).electronSafeStorage ||
    window.location.protocol === 'file:')

export const IS_DESKTOP = IS_ELECTRON || IS_TAURI
