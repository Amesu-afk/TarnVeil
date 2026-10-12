// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router-dom'
import Thread from './Thread'

const testState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { discussionId?: string }) => void>>(),
  getDiscussion: vi.fn(),
  addPost: vi.fn(),
  uploadFile: vi.fn(),
}))
vi.mock('../../app/AppContext', () => ({ useAppCtx: () => ({ token: 'test-token', user: { id: 'me', username: 'me' } }) }))
vi.mock('../../app/AppData', () => {
  const socket = {
    on: (name: string, listener: (event: { discussionId?: string }) => void) => {
      if (!testState.listeners.has(name)) testState.listeners.set(name, new Set())
      testState.listeners.get(name)!.add(listener)
    },
    off: (name: string, listener: (event: { discussionId?: string }) => void) => testState.listeners.get(name)?.delete(listener),
  }
  return { useAppData: () => ({ nameOf: (person: { username: string }) => person.username, markDiscussionRead: () => {}, setActiveDiscussion: () => {}, socket }) }
})
vi.mock('../../lib/net/api', () => ({ api: { getDiscussion: testState.getDiscussion, addPost: testState.addPost, uploadFile: testState.uploadFile }, fileUrl: (s: string) => s }))
vi.mock('../../components/ui/UserProfile', () => ({ ProfileName: ({ user }: { user: { username: string } }) => <span>{user.username}</span>, ProfileAvatar: () => <span /> }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false, useMobileActionsHost: () => null }))

const person = { id: 'peer', username: 'peer' }
const discussion = (id: string, contents: string[]) => ({ id, serverId: 'server', title: `Thread ${id}`, tags: [], pinned: false, createdAt: new Date().toISOString(), author: person, posts: contents.map((content, i) => ({ id: `${id}-${i}`, content, author: person, parentId: null, createdAt: new Date().toISOString(), reactions: [] })) })
function Layout() {
  const navigate = useNavigate()
  return <><button onClick={() => { void navigate('/two') }}>Next thread</button><Outlet context={{ id: 'server', name: 'Server', members: [], channels: [], ownerId: 'owner', role: 'member' }} /></>
}
async function start() {
  testState.getDiscussion.mockImplementation((id: string) => Promise.resolve({ discussion: discussion(id, ['Original message']) }))
  render(<MemoryRouter initialEntries={['/one']}><Routes><Route element={<Layout />}><Route path='/:discussionId' element={<Thread />} /></Route></Routes></MemoryRouter>)
  await act(async () => {})
}
const emit = (name: string, discussionId?: string) => testState.listeners.get(name)?.forEach(listener => listener({ discussionId }))
afterEach(() => { cleanup(); vi.useRealTimers(); testState.listeners.clear(); testState.getDiscussion.mockReset(); testState.addPost.mockReset(); testState.uploadFile.mockReset() })

describe('live discussion', () => {
  it('attaches a screenshot exposed only through clipboard files and keeps the reply draft', async () => {
    await start()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    testState.uploadFile.mockResolvedValue({ url: '/uploads/image.png', name: screenshot.name, type: screenshot.type, size: screenshot.size })
    const textarea = screen.getByPlaceholderText('Ответить в обсуждении') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Подпись к скриншоту' } })

    await act(async () => {
      fireEvent.paste(textarea, { clipboardData: { files: [screenshot], items: [] } })
    })

    expect(testState.uploadFile).toHaveBeenCalledExactlyOnceWith(screenshot, 'test-token')
    expect(screen.getByText('image.png')).toBeTruthy()
    expect(textarea.value).toBe('Подпись к скриншоту')
    expect(testState.addPost).not.toHaveBeenCalled()
  })

  it('displays a peer post without reloading and keeps the existing message mounted', async () => {
    await start(); const old = screen.getByText('Original message')
    testState.getDiscussion.mockResolvedValue({ discussion: discussion('one', ['Original message', 'Live peer message']) })
    vi.useFakeTimers(); act(() => emit('discussion_activity', 'one'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(screen.getByText('Live peer message')).toBeTruthy()
    expect(screen.getByText('Original message')).toBe(old)
  })
  it('coalesces a burst of events and ignores activity from a different thread', async () => {
    await start(); vi.useFakeTimers()
    act(() => { emit('discussion_activity', 'other'); for (let i = 0; i < 100; i++) emit('discussion_activity', 'one') })
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(testState.getDiscussion).toHaveBeenCalledTimes(2)
  })
  it('refreshes missed messages on reconnect', async () => {
    await start(); testState.getDiscussion.mockResolvedValue({ discussion: discussion('one', ['Missed while offline']) })
    vi.useFakeTimers(); act(() => emit('connect'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(screen.getByText('Missed while offline')).toBeTruthy()
  })
  it('continues updating during sustained activity without waiting for silence', async () => {
    await start(); vi.useFakeTimers()
    await act(async () => {
      for (let i = 0; i < 10; i++) {
        emit('discussion_activity', 'one')
        await vi.advanceTimersByTimeAsync(100)
      }
    })
    expect(testState.getDiscussion.mock.calls.length).toBeGreaterThan(2)
  })
  it('ignores a late response from the previous discussion after navigation', async () => {
    await start(); let finish: (data: unknown) => void = () => {}
    testState.getDiscussion.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    vi.useFakeTimers(); act(() => emit('discussion_activity', 'one'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    fireEvent.click(screen.getByRole('button', { name: 'Next thread' })); await act(async () => {})
    await act(async () => { finish({ discussion: discussion('one', ['Stale response']) }) })
    expect(screen.getByText('Thread two')).toBeTruthy()
    expect(screen.queryByText('Stale response')).toBeNull()
  })

  it('requests bounded pages and preserves the draft when paging and refreshing', async () => {
    await start()
    const page = (contents: string[], first: string, last: string, hasPrevious: boolean, hasNext: boolean) => ({ discussion: { ...discussion('one', contents), totalPosts: 2001, participantCount: 350, pageInfo: { firstCursor: first, lastCursor: last, hasPrevious, hasNext } } })
    testState.getDiscussion.mockResolvedValue(page(Array.from({ length: 100 }, (_, i) => `Page one ${i}`), 'first', 'last', false, true))
    vi.useFakeTimers(); act(() => emit('discussion_activity', 'one'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    const draft = screen.getByPlaceholderText('Ответить в обсуждении') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: 'Saved draft' } })
    testState.getDiscussion.mockResolvedValue(page(['Page two'], 'second-first', 'second-last', true, true))
    fireEvent.click(screen.getByRole('button', { name: 'Следующие сообщения' })); await act(async () => {})
    expect(testState.getDiscussion).toHaveBeenLastCalledWith('one', 'test-token', { limit: 100, after: 'last' })
    expect(screen.queryByText('Page one 0')).toBeNull(); expect(draft.value).toBe('Saved draft')
    act(() => emit('connect')); await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(testState.getDiscussion).toHaveBeenLastCalledWith('one', 'test-token', { limit: 100, start: 'second-first' })
    expect(screen.getByText(/2001 сообщение/)).toBeTruthy()
    expect(draft.value).toBe('Saved draft')
  })

  it('renders a reply even when its parent is outside the current page', async () => {
    await start()
    const data = discussion('one', ['Reply on another page'])
    testState.getDiscussion.mockResolvedValue({ discussion: { ...data, posts: data.posts.map(p => ({ ...p, parentId: 'outside', parent: { id: 'outside', content: 'Earlier parent', author: person } })) } })
    vi.useFakeTimers(); act(() => emit('discussion_activity', 'one'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(screen.getByText('Reply on another page')).toBeTruthy()
    expect(screen.getByText(/Earlier parent/)).toBeTruthy()
  })

  it('announces posts beyond a full page and lets the reader open them without losing the draft', async () => {
    await start()
    const full = discussion('one', Array.from({ length: 100 }, (_, i) => `Tail ${i}`))
    const pageInfo = { firstCursor: 'tail-first', lastCursor: 'tail-last', hasPrevious: true, hasNext: false }
    testState.getDiscussion.mockResolvedValue({ discussion: { ...full, pageInfo } })
    vi.useFakeTimers(); act(() => emit('discussion_activity', 'one'))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    const node = screen.getByText('Tail 50')
    testState.getDiscussion.mockResolvedValue({ discussion: { ...full, pageInfo: { ...pageInfo, hasNext: true } } })
    act(() => emit('discussion_activity', 'one')); await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(screen.getByRole('status', { name: 'Новые сообщения' })).toBeTruthy()
    expect(screen.getByText('Tail 50')).toBe(node)
    expect(document.querySelectorAll('.th-post')).toHaveLength(100)
    testState.getDiscussion.mockResolvedValue({ discussion: { ...discussion('one', ['Newest post']), pageInfo } })
    fireEvent.click(screen.getByRole('button', { name: 'К последним сообщениям' })); await act(async () => {})
    expect(testState.getDiscussion).toHaveBeenLastCalledWith('one', 'test-token', { limit: 100, latest: true })
    expect(screen.getByText('Newest post')).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Новые сообщения' })).toBeNull()
  })
  it('opens the last page and scrolls to an own post sent while reading older history', async () => {
    await start()
    const own = { ...discussion('one', ['My new post']).posts[0], id: 'own-new', author: { id: 'me', username: 'me' } }
    testState.addPost.mockResolvedValue({ post: own })
    testState.getDiscussion.mockResolvedValue({ discussion: { ...discussion('one', []), posts: [...discussion('one', Array.from({ length: 99 }, (_, i) => `Newest ${i}`)).posts, own], pageInfo: { firstCursor: 'new-first', lastCursor: 'new-last', hasPrevious: true, hasNext: false } } })
    const scroll = document.querySelector('.th-scroll')!
    Object.defineProperty(scroll, 'scrollHeight', { value: 1000 })
    const draft = screen.getByPlaceholderText('Ответить в обсуждении') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: 'My new post' } }); fireEvent.submit(draft.closest('form')!)
    await act(async () => {})
    expect(testState.getDiscussion).toHaveBeenLastCalledWith('one', 'test-token', { limit: 100, latest: true })
    expect(screen.getAllByText('My new post')).toHaveLength(1)
    expect(document.querySelectorAll('.th-post')).toHaveLength(100)
    expect(scroll.scrollTop).toBe(1000); expect(draft.value).toBe('')
  })
})
