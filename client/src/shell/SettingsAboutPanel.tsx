import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { Icon } from '../components/ui/Icon'
import { useAppCtx } from '../app/AppContext'
import { useAndroidUpdate } from '../components/AndroidUpdatePrompt'
import { useDesktopUpdate } from '../components/DesktopUpdatePrompt'
import { api, IS_ELECTRON, IS_TAURI } from '../lib/net/api'
import { copyText, cx } from '../lib/ui'
import { formatAgo } from '../lib/format'
import type { Release } from '../data/changelog'

// Сборка, отвечающая на запросы (GET /version)
interface ServerBuild {
  version: string
  commit: string | null
  startedAt: string
}

// Где именно запущено приложение — веб, APK или десктопная оболочка. Считается один раз:
// оболочка за время сессии не меняется.
const PLATFORM_LABEL =
  Capacitor.getPlatform() === 'android' ? 'Android' : IS_TAURI ? 'Windows (Tauri)' : IS_ELECTRON ? 'Windows' : 'Веб'

// Дата релиза «ГГГГ-ММ-ДД» → «31 июля 2026». Собираем локальным конструктором:
// new Date('2026-07-31') читается как UTC и в западных поясах уезжает на день назад.
function formatReleaseDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (!y || !m || !d) return iso
  return new Date(y, m - 1, d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

// Вкладка «Что нового»: версии приложения и сервера, история релизов.
// Вынесена из SettingsModal целиком; версия клиента читается из тех же
// update-контекстов, которыми пользуется вкладка обновлений.
export default function SettingsAboutPanel() {
  const { token } = useAppCtx()
  const androidUpdate = useAndroidUpdate()
  const desktopUpdate = useDesktopUpdate()

  // У APK и десктопной оболочки версия своя (её знает нативная часть), у веба — вшитая
  // в бандл на сборке. Нативную спрашивать не нужно: оба провайдера обновлений сами
  // узнают её при старте.
  const clientVersion = androidUpdate.installedVersion || desktopUpdate.installedVersion || __APP_VERSION__

  // Сборка сервера (GET /version). null — ещё не спрашивали.
  const [serverBuild, setServerBuild] = useState<ServerBuild | null>(null)
  const [aboutCopied, setAboutCopied] = useState(false)

  // История версий: подгружается отдельным чанком при заходе на вкладку.
  const [changelog, setChangelog] = useState<Release[] | null>(null)
  // Какие релизы раскрыты. Свежий раскрываем сами — обычно смотрят именно его.
  const [openReleases, setOpenReleases] = useState<Set<string>>(() => new Set())

  async function copyAbout() {
    const server = serverBuild?.version
      ? `${serverBuild.version}${serverBuild.commit ? ` · ${serverBuild.commit}` : ''}`
      : 'неизвестно'
    const ok = await copyText(
      [`TarnVeil ${clientVersion || '—'} · ${PLATFORM_LABEL}`, `Сервер: ${server}`, navigator.userAgent].join('\n')
    )
    if (ok) setAboutCopied(true)
  }

  // Что за сборка на сервере — панель монтируется только на этой вкладке.
  useEffect(() => {
    api
      .serverVersion(token)
      .then((r) => setServerBuild(r))
      .catch(() => setServerBuild({ version: '', commit: null, startedAt: '' }))
  }, [token])

  // История версий — там же. Отдельный чанк: в основной бандл её тащить незачем.
  useEffect(() => {
    let alive = true
    import('../data/changelog')
      .then((m) => {
        if (!alive) return
        setChangelog(m.CHANGELOG)
        // Раскрываем ту версию, что у пользователя установлена (а если её в истории
        // нет — самую свежую): именно её он и пришёл смотреть.
        const mine = m.CHANGELOG.find((r) => r.version === clientVersion)
        const first = mine ?? m.CHANGELOG[0]
        if (first) setOpenReleases(new Set([first.version]))
      })
      .catch(() => {
        if (alive) setChangelog([])
      })
    return () => {
      alive = false
    }
  }, [clientVersion])

  return (
    <div className="settings-panel">
      {/* «О приложении»: что установлено у пользователя и что крутится на сервере.
          Кнопка копирует обе строки — чтобы в поддержку присылали факты, а не «последняя». */}
      <label className="settings-label">О приложении</label>
      <div className="settings-about">
        <div className="settings-about-row">
          <span>Приложение</span>
          <b>{clientVersion || '—'} · {PLATFORM_LABEL}</b>
        </div>
        <div className="settings-about-row">
          <span>Сервер</span>
          <b>
            {serverBuild === null
              ? 'спрашиваем…'
              : serverBuild.version
                ? `${serverBuild.version}${serverBuild.commit ? ` · ${serverBuild.commit}` : ''}`
                : 'неизвестно'}
          </b>
        </div>
        {serverBuild?.startedAt && (
          <div className="settings-about-row">
            <span>Перезапущен</span>
            <b>{formatAgo(serverBuild.startedAt)}</b>
          </div>
        )}
        {/* именно .primary.small: .fr-btn описан в CSS страниц друзей/сообществ,
            а он в настройках может быть ещё не загружен (lazy-чанки) */}
        <button type="button" className="primary small" onClick={() => void copyAbout()}>
          {aboutCopied ? 'Скопировано ✓' : 'Скопировать для поддержки'}
        </button>
      </div>

      {/* История версий: заголовок-кнопка раскрывает список изменений релиза.
          Раскрыта та версия, что стоит у пользователя, — см. загрузку выше. */}
      <label className="settings-label" style={{ marginTop: 20 }}>История версий</label>
      {changelog === null ? (
        <div className="settings-hint">Загружаем…</div>
      ) : changelog.length === 0 ? (
        <div className="settings-hint">История версий недоступна.</div>
      ) : (
        <div className="settings-changelog">
          {changelog.map((rel) => {
            const open = openReleases.has(rel.version)
            const installed = rel.version === clientVersion
            return (
              <div key={rel.version} className={cx('settings-release', open && 'open')}>
                <button
                  type="button"
                  className="settings-release-head"
                  aria-expanded={open}
                  onClick={() =>
                    setOpenReleases((prev) => {
                      const next = new Set(prev)
                      if (!next.delete(rel.version)) next.add(rel.version)
                      return next
                    })
                  }
                >
                  <Icon name="chevron-right" size={14} className="settings-release-chevron" />
                  <b>Версия {rel.version}</b>
                  {installed && <span className="settings-release-badge">установлена</span>}
                  <span className="settings-release-date">{formatReleaseDate(rel.date)}</span>
                </button>
                {open && (
                  <ul className="settings-release-notes">
                    {rel.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
