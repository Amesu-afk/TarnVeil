import { Suspense } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { ErrorBoundary } from '../components/ErrorBoundary'
import TopNav from '../shell/TopNav'
import GuestBanner from '../shell/GuestBanner'
import ConnectionBanner from '../shell/ConnectionBanner'
import MobileNav from '../shell/MobileNav'
import VoiceBar from '../shell/VoiceBar'
import CallBar from '../shell/CallBar'
import CallScreen from '../shell/CallScreen'
import IncomingCall from '../shell/IncomingCall'
import MessageToasts from '../shell/MessageToasts'
import DesktopToastBridge from '../shell/DesktopToastBridge'
import MicrophonePermissionPrompt from '../shell/MicrophonePermissionPrompt'
import { AppDataProvider } from './AppData'
import { ClockProvider } from './Clock'
import { DialogProvider } from '../components/ui/Dialogs'
import { UserProfileProvider } from '../components/ui/UserProfile'
import { VoiceProvider } from './VoiceProvider'
import { useIsMobile } from '../hooks/useIsMobile'
import { useAndroidBack } from '../hooks/useAndroidBack'
import { cx } from '../lib/ui'
import { SettingsModalProvider } from '../shell/SettingsModalProvider'
import './mobile.css'

// Оболочка нового интерфейса. На десктопе — верхний навбар (TopNav);
// на узких экранах (телефон/Capacitor) — нижний таб-бар (MobileNav).
// AppDataProvider держит сокет/presence и общие данные; VoiceProvider — голос (TarnMedia),
// чтобы он не прерывался при переходах. Оба общие для оболочки, но НЕ для /legacy.
// UserProfileProvider — ВНУТРИ VoiceProvider: из карточки профиля можно позвонить
// (voice.startCall), поэтому ему нужен голосовой контекст.
// DialogProvider — выше обоих: диалоги подтверждения нужны и страницам, и самому VoiceProvider.
export default function AppShell() {
  const isMobile = useIsMobile()
  const location = useLocation()
  // На мобилке в самом диалоге (/messages/:id) прячем нижний таб-бар: это «погружённый»
  // экран со своим композером и кнопкой «назад», а не вкладка верхнего уровня.
  const immersive = /^\/messages\/(?:group\/)?[^/]+$/.test(location.pathname)
  // Раздел верхнего уровня (первый сегмент пути): home/messages/friends/communities.
  // Меняем key только при смене РАЗДЕЛА → плавный fade контента при переключении
  // вкладок навбара, но без переанимации/перемонтирования при заходе внутрь
  // диалога или сообщества (там тот же раздел).
  const section = location.pathname.split('/')[1] || 'home'
  // Аппаратная «Назад» на Android: слой → история → свернуть (см. хук).
  useAndroidBack()
  return (
    <ClockProvider>
      <DialogProvider>
        <AppDataProvider>
          <VoiceProvider>
            <UserProfileProvider>
              <SettingsModalProvider>
                <div className={cx('app-root', isMobile && 'mobile')}>
                  {!isMobile && <TopNav />}
                  <GuestBanner />
                  <ConnectionBanner />
                  <div className="app-main">
                    <div className="page-fade" key={section}>
                      <ErrorBoundary compact key={location.key}>
                        <Suspense fallback={<div className="center route-loading">Загрузка…</div>}>
                          <Outlet />
                        </Suspense>
                      </ErrorBoundary>
                    </div>
                  </div>
                  <VoiceBar />
                  <CallBar />
                  <CallScreen />
                  <IncomingCall />
                  <MicrophonePermissionPrompt />
                  <MessageToasts />
                  <DesktopToastBridge />
                  {isMobile && !immersive && <MobileNav />}
                </div>
              </SettingsModalProvider>
            </UserProfileProvider>
          </VoiceProvider>
        </AppDataProvider>
      </DialogProvider>
    </ClockProvider>
  )
}
