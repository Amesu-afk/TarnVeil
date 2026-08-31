// Content-Security-Policy для веб-клиента.
//
// Зачем: bearer-токен лежит в localStorage, а рядом в IndexedDB — приватные ключи E2EE.
// Найденного XSS нет, но при его появлении CSP — единственное, что мешает утащить и то,
// и другое: без неё внедрённый скрипт грузится с любого домена и шлёт куда угодно.
//
// Как включается. По умолчанию политика уходит в режиме ОТЧЁТА (Report-Only): браузер
// ничего не блокирует, а нарушения пишет в консоль. Это сознательно — приложение
// поднимает WebRTC, AudioWorklet из blob:, wasm-шумодав и внешние гифки, и включать
// боевую блокировку, не посмотрев сутки на отчёты, значит рискнуть звонками у всех.
// Когда отчёты чистые — CSP_REPORT_ONLY=false, и та же самая политика начинает работать.
//
// CSP_ENABLED=false выключает заголовок целиком (аварийный рубильник на проде).
export const CSP_ENABLED = process.env.CSP_ENABLED !== 'false'
export const CSP_REPORT_ONLY = process.env.CSP_REPORT_ONLY !== 'false'

// Хосты, с которых приходят гифки: поиск идёт через наш /gifs, но сами файлы клиент
// тянет напрямую (см. client/src/lib/format.ts — там же список разрешённых доменов).
const GIF_HOSTS = ['https://media.klipy.com', 'https://static.klipy.com', 'https://media.tenor.com', 'https://*.giphy.com']

// Яндекс.Метрика. Живёт только на публичных экранах и сносится при входе
// (client/src/lib/metrics.ts), но пока сессии нет — её скрипт и пиксель обязаны грузиться.
const METRIKA = ['https://mc.yandex.ru', 'https://yandex.ru']

export function cspDirectives(): Record<string, string[]> {
  return {
    defaultSrc: ["'self'"],

    // Инлайновых скриптов в index.html нет (единственный <script> там —
    // application/ld+json, а это данные: CSP неисполняемые типы не проверяет), поэтому
    // 'unsafe-inline' не нужен — ради этого CSP в основном и затевается.
    //   wasm-unsafe-eval — шумодавы (onnxruntime-web) компилируют wasm-модуль;
    //   blob: — AudioWorklet грузится из Blob-URL (client/src/lib/audio/workletLoader.ts),
    //           а загрузка модуля worklet проверяется именно script-src.
    scriptSrc: ["'self'", "'wasm-unsafe-eval'", 'blob:', ...METRIKA],

    // Инлайновые стили есть и никуда не денутся: сотни элементов расставляются через
    // style.cssText (распад сообщения, раскладка звонка). style-src-attr иначе их срежет.
    styleSrc: ["'self'", "'unsafe-inline'"],

    // data: — иконки и снимки кадров; blob: — расшифрованные вложения E2EE;
    // https: — картинки превью ссылок, которые ведут на произвольные сайты.
    imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
    mediaSrc: ["'self'", 'data:', 'blob:', ...GIF_HOSTS],
    fontSrc: ["'self'", 'data:'],

    // ws:/wss: — Socket.IO и сигналинг TarnMedia. Адрес SFU задаётся конфигурацией
    // развёртывания и может жить на своём хосте, поэтому схема, а не список доменов.
    connectSrc: ["'self'", 'ws:', 'wss:', 'blob:', 'data:', ...METRIKA],

    // Web Worker'ы шумодава собраны в бандл (свой origin), worklet — из blob:.
    workerSrc: ["'self'", 'blob:'],

    // Встраивать себя в чужой iframe не даём (кликджекинг) и сами чужих не встраиваем.
    frameSrc: ["'none'"],
    frameAncestors: ["'none'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
  }
}
