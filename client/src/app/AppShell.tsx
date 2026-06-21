import { Outlet, useLocation } from 'react-router-dom'
import TopNav from '../shell/TopNav'
import MobileNav from '../shell/MobileNav'
import VoiceBar from '../shell/VoiceBar'
import CallBar from '../shell/CallBar'
import CallScreen from '../shell/CallScreen'
import IncomingCall from '../shell/IncomingCall'
import { AppDataProvider } from './AppData'
import { VoiceProvider } from './VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import { cx } from '../lib/ui'
import './mobile.css'

// Оболочка нового интерфейса. На десктопе — верхний навбар (TopNav);
// на узких экранах (телефон/Capacitor) — нижний таб-бар (MobileNav).
// AppDataProvider держит сокет/presence и общие данные; VoiceProvider — голос (LiveKit),
// чтобы он не прерывался при переходах. Оба общие для оболочки, но НЕ для /legacy.
export default function AppShell() {
  const isMobile = useIsMobile()
  const location = useLocation()
  // На мобилке в самом диалоге (/messages/:id) прячем нижний таб-бар: это «погружённый»
  // экран со своим композером и кнопкой «назад», а не вкладка верхнего уровня.
  const immersive = /^\/messages\/[^/]+$/.test(location.pathname)
  return (
    <AppDataProvider>
      <VoiceProvider>
        <div className={cx('app-root', isMobile && 'mobile')}>
          {!isMobile && <TopNav />}
          <div className="app-main">
            <Outlet />
          </div>
          <VoiceBar />
          <CallBar />
          <CallScreen />
          <IncomingCall />
          {isMobile && !immersive && <MobileNav />}
        </div>
      </VoiceProvider>
    </AppDataProvider>
  )
}
