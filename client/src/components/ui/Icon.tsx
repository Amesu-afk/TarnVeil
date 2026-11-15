import type { ReactNode } from 'react'

// Набор линейных иконок (24×24, stroke=currentColor) для навбара и меню «Создать».
// Добавляем по мере надобности — пока минимум для оболочки.
const ICONS: Record<string, ReactNode> = {
  home: <path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  chat: <path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-4 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />,
  friends: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 20c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5" />
      <path d="M16 5.5a3 3 0 0 1 0 5.5" />
      <path d="M20.5 20c0-2.4-1.3-4.2-3.4-5" />
    </>
  ),
  communities: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.6" />
      <rect x="13" y="4" width="7" height="7" rx="1.6" />
      <rect x="4" y="13" width="7" height="7" rx="1.6" />
      <rect x="13" y="13" width="7" height="7" rx="1.6" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  crown: (
    <>
      <path d="m3 7 4.5 4L12 4l4.5 7L21 7l-2 11H5z" />
      <path d="M5 21h14" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.4-3.4" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c2.6 2.3 4 5.2 4 8.5s-1.4 6.2-4 8.5c-2.6-2.3-4-5.2-4-8.5s1.4-6.2 4-8.5z" />
    </>
  ),
  bell: <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  'chevron-left': <path d="m15 6-6 6 6 6" />,
  reply: <path d="M9 17 4 12l5-5v3h4.5c3.6 0 6.5 2.9 6.5 6.5V18c-1.4-2.6-3.5-4-6.5-4H9z" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  palette: (
    <>
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c1.7 0 3-1.3 3-3 0-.78-.3-1.48-.8-2-.48-.5-.78-1.2-.78-1.98 0-1.66 1.34-3 3-3H18c2.2 0 4-1.8 4-4 0-4.42-4.5-8-10-8z" />
      <g fill="currentColor" stroke="none">
        <circle cx="8" cy="8" r="1.2" />
        <circle cx="6.4" cy="12.4" r="1.2" />
        <circle cx="12.8" cy="6.3" r="1.2" />
        <circle cx="16.6" cy="9.6" r="1.2" />
      </g>
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z" />,
  video: (
    <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="m16 10 5-2.5v9L16 14" />
    </>
  ),
  'video-off': (
    <>
      <path d="M16 16V8a2 2 0 0 0-2-2H7M4 6.2A2 2 0 0 0 3 8v8a2 2 0 0 0 2 2h9" />
      <path d="m16 10 5-2.5v9" />
      <path d="M3 3 21 21" />
    </>
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
      <path d="M12 13.5V8m0 0-2.2 2.2M12 8l2.2 2.2" />
    </>
  ),
  smartphone: (
    <>
      <rect x="7" y="2" width="10" height="20" rx="2" />
      <path d="M10.5 18h3" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  maximize: (
    <>
      <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
    </>
  ),
  minimize: (
    <>
      <path d="M8 3v5H3M16 3v5h5M8 21v-5H3M16 21v-5h5" />
    </>
  ),
  speaker: (
    <>
      <path d="M4 9.5v5h3.5L13 19V5L7.5 9.5z" />
      <path d="M16.5 8.5a5 5 0 0 1 0 7" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
  signal: (
    <>
      <path d="M5 20v-3" />
      <path d="M10 20v-7" />
      <path d="M15 20v-11" />
      <path d="M20 20V5" />
    </>
  ),
  eq: (
    <>
      <path d="M4 10v4" />
      <path d="M9 7v10" />
      <path d="M14 9v6" />
      <path d="M19 6v12" />
    </>
  ),
  'message-plus': <path d="M21 11.5A8.4 8.4 0 0 1 8.2 19l-5.2 1.5L4.5 16A8.4 8.4 0 1 1 21 11.5zM12 8v6M9 11h6" />,
  group: (
    <>
      <circle cx="9" cy="9" r="3" />
      <circle cx="17" cy="10" r="2.3" />
      <path d="M3.5 19c0-2.8 2.5-4.6 5.5-4.6s5.5 1.8 5.5 4.6" />
      <path d="M15.6 19c.2-1.9 1.6-3.2 3.9-3.2" />
    </>
  ),
  'community-plus': (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.6" />
      <rect x="13" y="4" width="7" height="7" rx="1.6" />
      <rect x="4" y="13" width="7" height="7" rx="1.6" />
      <path d="M16.5 14.5v5M14 17h5" />
    </>
  ),
  link: <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 1 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 1 0 7 7l1-1" />,
  star: <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.165.751a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.61 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.005a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.61-1.878L2.162 9.79a.53.53 0 0 1 .294-.904l5.165-.751a2.12 2.12 0 0 0 1.596-1.16z" />,
  'user-plus': (
    <>
      <circle cx="10" cy="8" r="3.2" />
      <path d="M3.6 20c0-3.4 2.9-5.7 6.4-5.7 1 0 2 .2 2.8.55" />
      <path d="M18 14.5v5M15.5 17h5" />
    </>
  ),
  shield: <path d="M12 3.5 19 6v5.4c0 4.6-3 7.7-7 9-4-1.3-7-4.4-7-9V6z" />,
  dots: (
    <g fill="currentColor" stroke="none">
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </g>
  ),
  sliders: (
    <>
      <path d="M4 7h9M17.5 7H20" />
      <circle cx="15" cy="7" r="2.4" />
      <path d="M4 17h2.5M11 17h9" />
      <circle cx="8.5" cy="17" r="2.4" />
    </>
  ),
  phone: <path d="M6.5 4h3l1.4 3.6-1.8 1.3a11 11 0 0 0 4.9 4.9l1.3-1.8L19 13.5v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.5 6.2 2 2 0 0 1 6.5 4z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  'check-double': (
    <>
      <path d="m1.5 12.5 4 4L13 6.5" />
      <path d="m9.5 12.5 4 4L21 6.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5l3.2 2" />
    </>
  ),
  retry: (
    <>
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
      <path d="M21 3v5h-5" />
    </>
  ),
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />,
  trash: <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M10 11v6M14 11v6" />,
  send: <path d="M22 3 11 14M22 3l-7 19-4-8-8-4z" />,
  download: <path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M5 21h14" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="m5.5 17 4.2-4.2 3.1 3.1 2.1-2.1 3.6 3.2" />
    </>
  ),
  pin: (
    <>
      <path d="M9 4h6l-1 7 3 3v2h-5v6l-1 1-1-1v-6H4v-2l3-3z" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  'camera-switch': (
    <>
      <path d="M4 7h4l1.5-2h5L16 7h4v12H4z" />
      <path d="M8 12a4 4 0 0 1 7-1l1 1M16 12V9M16 12h-3M16 15a4 4 0 0 1-7 1l-1-1M8 15v3M8 15h3" />
    </>
  ),
  // Открытый замок — состояние «сквозного шифрования нет». Дужка отведена вправо
  // и не сомкнута: закрытый замок в этом состоянии обещал бы защиту, которой нет.
  'lock-open': (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.5-2" />
    </>
  ),
  paperclip: <path d="M21 11.3 12 20.3a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.6 1.6 0 0 1-2.3-2.3l8-8" />,
  headphones: (
    <>
      <path d="M4 14v-2a8 8 0 0 1 16 0v2" />
      <rect x="3" y="13.5" width="4.5" height="6.5" rx="1.6" />
      <rect x="16.5" y="13.5" width="4.5" height="6.5" rx="1.6" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <path d="M12 17v4" />
    </>
  ),
  'mic-off': (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M6 11a6 6 0 0 0 12 0" />
      <path d="M12 17v4" />
      <path d="M4 4 20 20" />
    </>
  ),
  deafen: (
    <>
      <path d="M4 14v-2a8 8 0 0 1 16 0v2" />
      <rect x="3" y="13.5" width="4.5" height="6.5" rx="1.6" />
      <rect x="16.5" y="13.5" width="4.5" height="6.5" rx="1.6" />
      <path d="M3 3 21 21" />
    </>
  ),
  leave: (
    <>
      <path d="M14 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
      <path d="M10 8l-4 4 4 4" />
      <path d="M6 12h9" />
    </>
  ),
  smile: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </>
  ),
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />,
  pause: (
    <g fill="currentColor" stroke="none">
      <rect x="6.5" y="5" width="3.6" height="14" rx="1.3" />
      <rect x="13.9" y="5" width="3.6" height="14" rx="1.3" />
    </g>
  ),
}

export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name] ?? null}
    </svg>
  )
}
