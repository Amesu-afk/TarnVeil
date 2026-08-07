import { useId } from 'react'
import { cx } from '../../lib/ui'

// Маскот-призрак для крупных карточек (экран первого входа, пустые состояния).
// Тот же силуэт и та же палитра, что у логотипа в assets/logo-ghost.svg, но рисуется
// инлайном: логотип-картинку нельзя ни перекрасить, ни надеть на неё наушники.
//
// Градиенты в SVG адресуются по id, а id глобальны на всю страницу: два призрака на
// одном экране (а их на первом входе как раз два) поделили бы одни defs, и правки
// одного молча меняли бы другого. Поэтому к каждому id приклеен uid инстанса.

export type GhostVariant = 'plain' | 'headphones'

export default function Ghost({
  size = 120,
  variant = 'plain',
  sparkles = false,
  className,
}: {
  size?: number
  variant?: GhostVariant
  sparkles?: boolean
  className?: string
}) {
  // useId возвращает «:r1:» — двоеточия ломают url(#…), поэтому чистим.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const id = (name: string) => `${name}-${uid}`

  return (
    <svg
      className={cx('ghost-mascot', className)}
      width={size}
      height={size}
      viewBox="270 250 700 720"
      fill="none"
      role="img"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id('body')} x1="398" y1="348" x2="866" y2="905" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#b960e9" />
          <stop offset=".35" stopColor="#8042ce" />
          <stop offset=".7" stopColor="#44309a" />
          <stop offset="1" stopColor="#211650" />
        </linearGradient>
        <radialGradient
          id={id('light')}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(512 421) rotate(43) scale(445 470)"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#d783fa" stopOpacity=".52" />
          <stop offset=".42" stopColor="#9c51e2" stopOpacity=".18" />
          <stop offset="1" stopColor="#6435bf" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id('rim')} x1="296" y1="715" x2="882" y2="414" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#c778ff" />
          <stop offset=".58" stopColor="#e9aaff" />
          <stop offset="1" stopColor="#b86cff" />
        </linearGradient>
        <linearGradient id={id('face')} x1="534" y1="520" x2="646" y2="677" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#11102d" />
          <stop offset="1" stopColor="#171044" />
        </linearGradient>
        <linearGradient id={id('band')} x1="362" y1="300" x2="910" y2="600" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#a163f5" />
          <stop offset=".5" stopColor="#d3a2ff" />
          <stop offset="1" stopColor="#8b4fe0" />
        </linearGradient>
        <clipPath id={id('clip')}>
          <path d={BODY} />
        </clipPath>
      </defs>

      <g transform="translate(17 0)">
        {variant === 'headphones' && (
          // Дужка рисуется ПОД телом, чтобы уходить за голову, а чашки — поверх.
          <path
            d="M366 566C366 386 486 268 636 268C786 268 906 386 906 566"
            fill="none"
            stroke={`url(#${id('band')})`}
            strokeWidth="30"
            strokeLinecap="round"
          />
        )}

        <path d={BODY} fill={`url(#${id('body')})`} />
        <g clipPath={`url(#${id('clip')})`}>
          <rect x="270" y="285" width="640" height="680" fill={`url(#${id('light')})`} />
          <path
            d="M294 716C352 690 387 632 387 550C387 414 500 306 642 306C776 306 884 415 884 550"
            fill="none"
            stroke={`url(#${id('rim')})`}
            strokeWidth="28"
            strokeLinecap="round"
            opacity=".88"
          />
        </g>

        {/* Глаза и улыбка — из логотипа один в один, иначе маскот перестаёт быть «тем самым» */}
        <rect x="517" y="518" width="50" height="87" rx="25" fill={`url(#${id('face')})`} />
        <rect x="676" y="518" width="50" height="87" rx="25" fill={`url(#${id('face')})`} />
        <path
          d="M590 626C609 635 634 636 653 626C661 622 666 628 663 637C656 656 639 666 621 666C602 666 586 655 580 638C576 627 582 622 590 626Z"
          fill={`url(#${id('face')})`}
        />

        {variant === 'headphones' && (
          <>
            <rect x="344" y="512" width="74" height="136" rx="37" fill={`url(#${id('band')})`} />
            <rect x="360" y="530" width="42" height="100" rx="21" fill="#2a1a52" opacity=".55" />
            <rect x="854" y="512" width="74" height="136" rx="37" fill={`url(#${id('band')})`} />
            <rect x="870" y="530" width="42" height="100" rx="21" fill="#2a1a52" opacity=".55" />
            {/* Микрофон на штанге — карточка обещает разговор, а не прослушивание */}
            <path d="M398 640C430 720 470 762 520 776" fill="none" stroke={`url(#${id('band')})`} strokeWidth="16" strokeLinecap="round" />
            <ellipse cx="536" cy="778" rx="30" ry="22" fill={`url(#${id('band')})`} />
          </>
        )}
      </g>

      {sparkles && (
        <g fill="#c9a2ff">
          <path d="M330 430c14-4 18-8 22-22 4 14 8 18 22 22-14 4-18 8-22 22-4-14-8-18-22-22Z" opacity=".85" />
          <path d="M878 356c9-3 12-6 14-14 3 8 6 11 14 14-8 3-11 6-14 14-2-8-5-11-14-14Z" opacity=".6" />
          <path d="M332 690c8-2 10-5 12-12 2 7 5 10 12 12-7 2-10 5-12 12-2-7-4-10-12-12Z" opacity=".5" />
        </g>
      )}
    </svg>
  )
}

// Силуэт призрака — тот же контур, что в logo-ghost.svg
const BODY =
  'M884 550C884 415 776 306 642 306C500 306 387 414 387 550C387 632 352 683 294 709C287 712 287 719 294 723C322 735 351 737 388 737V853C388 893 408 908 429 901C455 893 472 865 493 850C507 839 525 844 534 855C550 875 551 905 558 924C566 946 590 949 611 943C650 932 673 899 697 866C710 848 724 841 742 843C768 845 781 860 789 879C799 902 819 902 834 893C864 876 886 829 886 754V604L884 550Z'
