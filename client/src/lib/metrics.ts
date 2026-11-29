// Яндекс.Метрика поднимается ТОЛЬКО на публичных экранах — до входа в аккаунт.
//
// Причина: счётчик прописан в единственном index.html всего SPA, поэтому раньше он
// работал и после авторизации. Вебвизор снимает DOM как есть, и в записи попадали
// превью личной переписки (расшифрованные на клиенте), список пользователей в
// админ-панели с логинами и прочая приватная начинка. Для мессенджера с E2EE это
// прямое противоречие обещанию: сообщения шифруются от нашего же сервера, а затем
// уезжали бы к третьей стороне открытым текстом.
//
// Отсюда правило: пока сессии нет — считаем (нужно для маркетинговых целей ниже),
// как только появился токен — счётчик уничтожаем.

const COUNTER_ID = 110766970
const TAG_URL = `https://mc.yandex.ru/metrika/tag.js?id=${COUNTER_ID}`

type MarketingGoal =
  | 'pwa_install_clicked'
  | 'pwa_installed'
  | 'share_clicked'
  | 'guest_started'
  | 'registration_started'
  | 'windows_download'
  | 'android_download'
  | 'guest_succeeded'
  | 'registration_succeeded'
  | 'login_succeeded'
  | 'demo_opened'

type YandexMetrika = {
  (counterId: number, method: 'reachGoal', goal: MarketingGoal, params?: undefined, callback?: () => void): void
  (counterId: number, method: 'init', options: Record<string, unknown>): void
  (counterId: number, method: 'destruct'): void
  a?: unknown[][]
  l?: number
}

type MetrikaWindow = Window & { ym?: YandexMetrika }

let started = false
// Однажды уничтожив счётчик, в этой вкладке его больше не поднимаем: повторная
// инициализация после destruct Метрикой не поддерживается. Побочный эффект —
// выход из аккаунта без перезагрузки страницы дальше не считается.
let destroyed = false

// Нативные оболочки (Android/Tauri/Electron) и локальная разработка живут на
// localhost/file://. Их сессии в веб-статистику пускать незачем.
function isPublicWebHost(): boolean {
  const host = window.location.hostname
  return host === 'tarnveil.ru' || host === 'www.tarnveil.ru'
}

// QR-login URL carries a bearer secret in its fragment. Never load a third-party
// script on that route: sanitising only the init URL is not enough because the
// script can read window.location itself.
function isQrLoginRoute(): boolean {
  const route = window.location.hash.replace(/^#/, '')
  return route === '/qr' || route.startsWith('/qr?') || route.startsWith('/qr/')
}

function analyticsUrl(): string {
  const url = new URL(window.location.href)
  url.hash = ''
  for (const key of ['id', 's', 'secret', 'token', 'code']) url.searchParams.delete(key)
  return url.toString()
}

// Официальный сниппет Метрики: до загрузки tag.js вызовы копятся в очереди ym.a.
function ensureQueue(): YandexMetrika {
  const target = window as MetrikaWindow
  if (!target.ym) {
    const queue = function (...args: unknown[]) {
      ;(queue.a = queue.a || []).push(args)
    } as YandexMetrika
    queue.l = Date.now()
    target.ym = queue
  }
  return target.ym
}

export function startMetrika(): void {
  if (started || destroyed || !isPublicWebHost() || isQrLoginRoute() || new URLSearchParams(window.location.search).get('analytics') === 'off') return
  started = true

  const ym = ensureQueue()
  if (!document.querySelector(`script[src="${TAG_URL}"]`)) {
    const script = document.createElement('script')
    script.async = true
    script.src = TAG_URL
    script.dataset.metrika = 'tarnveil'
    document.head.appendChild(script)
  }

  ym(COUNTER_ID, 'init', {
    ssr: true,
    webvisor: true,
    clickmap: true,
    ecommerce: 'dataLayer',
    referrer: document.referrer,
    url: analyticsUrl(),
    accurateTrackBounce: true,
    trackLinks: true,
  })
}

export function stopMetrika(): void {
  destroyed = true
  if (!started) return
  started = false
  const target = window as MetrikaWindow
  try {
    target.ym?.(COUNTER_ID, 'destruct')
  } catch {
    /* tag.js мог не успеть загрузиться — тогда и записывать было нечему */
  }
  document.querySelectorAll('script[data-metrika="tarnveil"]').forEach((node) => node.remove())
}

export function reachMarketingGoal(goal: MarketingGoal): void {
  if (!started) return
  const ym = (window as MetrikaWindow).ym
  if (typeof ym === 'function') ym(COUNTER_ID, 'reachGoal', goal)
}

// Finish the public conversion before App destroys the counter and renders private
// content. Never send credentials, file names, user IDs or conversation contents.
// A blocked analytics script must not prevent authentication.
export function finishMarketingConversion(goal: 'guest_succeeded' | 'registration_succeeded' | 'login_succeeded'): Promise<void> {
  if (!started) return Promise.resolve()
  const ym = (window as MetrikaWindow).ym
  if (typeof ym !== 'function') return Promise.resolve()
  return new Promise(resolve => {
    const timer = window.setTimeout(resolve, 600)
    try {
      ym(COUNTER_ID, 'reachGoal', goal, undefined, () => {
        window.clearTimeout(timer)
        resolve()
      })
    } catch {
      window.clearTimeout(timer)
      resolve()
    }
  })
}
