import { Outlet } from 'react-router-dom'
import TopNav from '../shell/TopNav'
import VoiceBar from '../shell/VoiceBar'
import CallBar from '../shell/CallBar'
import IncomingCall from '../shell/IncomingCall'
import { AppDataProvider } from './AppData'
import { VoiceProvider } from './VoiceProvider'

// Оболочка нового интерфейса: верхний навбар + область страницы (Outlet роутера).
// AppDataProvider держит сокет/presence и общие данные; VoiceProvider — голос (LiveKit),
// чтобы он не прерывался при переходах. Оба общие для оболочки, но НЕ для /legacy.
export default function AppShell() {
  return (
    <AppDataProvider>
      <VoiceProvider>
        <div className="app-root">
          <TopNav />
          <div className="app-main">
            <Outlet />
          </div>
          <VoiceBar />
          <CallBar />
          <IncomingCall />
        </div>
      </VoiceProvider>
    </AppDataProvider>
  )
}
