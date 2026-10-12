import { createContext, useContext, useState, type ReactNode } from 'react'
import SettingsModal, { type SettingsTab } from './SettingsModal'

const SettingsContext = createContext<((tab?: SettingsTab) => void) | null>(null)

// The modal must outlive the desktop/mobile navigation and routed pages.
export function SettingsModalProvider({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<SettingsTab | null>(null)
  return (
    <SettingsContext.Provider value={(initialTab = 'profile') => setTab(initialTab)}>
      {children}
      {tab && <SettingsModal initialTab={tab} onClose={() => setTab(null)} />}
    </SettingsContext.Provider>
  )
}

export function useSettingsModal() {
  const openShared = useContext(SettingsContext)
  // Standalone/legacy pages can still own a modal when there is no app shell.
  const [tab, setTab] = useState<SettingsTab | null>(null)
  return {
    openSettings: openShared ?? ((initialTab: SettingsTab = 'profile') => setTab(initialTab)),
    settingsModal: !openShared && tab
      ? <SettingsModal initialTab={tab} onClose={() => setTab(null)} />
      : null,
  }
}
