// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminAnnouncementsPanel from './AdminAnnouncementsPanel'

const controls = vi.hoisted(() => ({
  list: [
    { id: 'a1', title: 'Старое объявление', body: 'Текст старого', createdAt: new Date().toISOString(), createdBy: 'admin' }
  ],
  create: vi.fn(async () => ({
    announcement: { id: 'a2', title: 'Новое', body: 'Текст нового', createdAt: new Date().toISOString(), createdBy: 'admin' }
  })),
  remove: vi.fn(async () => {})
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ token: 'local-test' })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    listAnnouncements: vi.fn(async () => ({ announcements: controls.list })),
    adminCreateAnnouncement: controls.create,
    adminDeleteAnnouncement: controls.remove
  }
}))

beforeEach(() => {
  controls.list = [
    { id: 'a1', title: 'Старое объявление', body: 'Текст старого', createdAt: new Date().toISOString(), createdBy: 'admin' }
  ]
  controls.create.mockClear()
  controls.remove.mockClear()
  vi.stubGlobal('confirm', vi.fn(() => true))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('AdminAnnouncementsPanel', () => {
  it('показывает опубликованное и публикует новое', async () => {
    render(<AdminAnnouncementsPanel />)
    expect(await screen.findByText('Старое объявление')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText(/Пространственные комнаты/), { target: { value: '  Новое  ' } })
    fireEvent.change(screen.getByPlaceholderText(/увидят все пользователи/), { target: { value: ' Текст нового ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Опубликовать' }))

    await waitFor(() => expect(controls.create).toHaveBeenCalledWith('Новое', 'Текст нового', 'local-test'))
    expect(await screen.findByText('Новое')).toBeTruthy()
  })

  it('удаление спрашивает подтверждение и убирает строку', async () => {
    render(<AdminAnnouncementsPanel />)
    await screen.findByText('Старое объявление')
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(controls.remove).toHaveBeenCalledWith('a1', 'local-test'))
    await waitFor(() => expect(screen.queryByText('Старое объявление')).toBeNull())
  })
})
