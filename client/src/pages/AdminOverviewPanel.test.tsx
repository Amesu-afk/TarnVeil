// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import AdminOverviewPanel from './AdminOverviewPanel'

const controls = vi.hoisted(() => ({
  system: vi.fn(async () => ({
    cpu: { percent: 42, cores: 8, load1: 1.2, load5: 1.0, load15: 0.8 },
    memory: { total: 1000, available: 400, used: 600 },
    disk: null,
    storage: { dbBytes: 12345, uploadsBytes: null, uploadsFiles: null },
    backups: null,
    process: { rss: 100000, heapUsed: 50000, uptimeSec: 3661, node: 'v24' },
    host: { uptimeSec: 90000, platform: 'win32', arch: 'x64', hostname: 'test' },
    online: { foreground: 3, connected: 5, sockets: 7 }
  }))
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ token: 'local-test' })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    adminStats: vi.fn(async () => ({
      totals: { users: 120, servers: 4, channels: 9, messages: 5000, dms: 300, discussions: 40, posts: 900, events: 2 },
      usersNew7: 5,
      usersNew30: 20,
      messages7: 100,
      activeDay: 30,
      activeWeek: 80,
      bannedActive: 1,
      reportsOpen: 2,
      signups: [{ date: '2026-12-01', count: 3 }],
      topServers: [{ id: 's1', name: 'Клуб', members: 12, channels: 2 }],
      topUsers: [{ id: 'u1', username: 'anna', displayName: 'Анна', messages: 42 }]
    })),
    adminSystem: controls.system
  }
}))

beforeEach(() => {
  controls.system.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('AdminOverviewPanel', () => {
  it('показывает статистику и живые метрики сервера', async () => {
    render(<AdminOverviewPanel onError={() => {}} />)
    expect(await screen.findByText('120')).toBeTruthy()
    expect(screen.getByText('Клуб')).toBeTruthy()
    expect(await screen.findByText('42%')).toBeTruthy()
    expect(screen.getByText('Процессор')).toBeTruthy()
    await waitFor(() => expect(controls.system).toHaveBeenCalled())
  })

  it('ошибка загрузки статистики уходит в onError', async () => {
    const onError = vi.fn()
    const { api } = await import('../lib/net/api')
    vi.mocked(api.adminStats).mockRejectedValueOnce(new Error('Сервер недоступен'))
    render(<AdminOverviewPanel onError={onError} />)
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Сервер недоступен'))
  })
})
