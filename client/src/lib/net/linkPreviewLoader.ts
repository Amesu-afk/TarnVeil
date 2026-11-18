import { api } from './api'
import { currentToken } from './sessionToken'

export type LinkPreviewMeta = {
  title?: string
  description?: string
  image?: string
  imageLayout?: 'thumbnail'
  video?: string
  videoType?: string
  embed?: string
  site?: string
  unavailable?: 'restricted' | 'no_image'
}

type Job = { controller: AbortController; consumers: number; settled: boolean; promise: Promise<LinkPreviewMeta> }
type Session = { cache: Map<string, { expiresAt: number; staleUntil: number; data: LinkPreviewMeta }>; pending: Map<string, Job> }
const sessions = new Map<string, Session>()
const MAX_CACHE_ENTRIES = 256
const hasMedia = (data: LinkPreviewMeta) => !!(data.image || data.video || data.embed)
const abortError = () => new DOMException('Preview request cancelled', 'AbortError')

function sessionFor(token: string): Session {
  const key = currentToken(token)
  let session = sessions.get(key)
  if (!session) {
    if (sessions.size >= 2) {
      const oldest = sessions.keys().next().value as string
      sessions.get(oldest)?.pending.forEach(job => job.controller.abort())
      sessions.delete(oldest)
    }
    session = { cache: new Map(), pending: new Map() }
    sessions.set(key, session)
  }
  return session
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return }
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(abortError()) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function fetchWithRetry(url: string, token: string, signal: AbortSignal): Promise<LinkPreviewMeta> {
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw abortError()
    try {
      const data: LinkPreviewMeta = await api.getLinkPreview(url, token, signal)
      if (signal.aborted) throw abortError()
      return data
    } catch (error) {
      if (signal.aborted) throw abortError()
      const failure = error as { status?: number; data?: { retryAfterSec?: unknown } } | null
      const status = failure?.status
      if (attempt >= 2 || (status !== 429 && status !== 0 && !(typeof status === 'number' && status >= 500))) throw error
      const seconds = failure?.data?.retryAfterSec
      const delay = status === 429 && typeof seconds === 'number' && Number.isFinite(seconds)
        ? Math.min(120_000, Math.max(1000, Math.ceil(seconds * 1000))) : 1000 * (attempt + 1)
      await waitForRetry(delay, signal)
    }
  }
}

// The same URL can appear in several messages and the media gallery. Share one
// request and retain successful results across chat reentry within this session.
export function loadLinkPreview(url: string, token: string, signal?: AbortSignal): Promise<LinkPreviewMeta> {
  if (signal?.aborted) return Promise.reject(abortError())
  const session = sessionFor(token)
  const cached = session.cache.get(url)
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.data)
  let job = session.pending.get(url)
  if (!job) {
    const created: Job = { controller: new AbortController(), consumers: 0, settled: false, promise: null! }
    const removePending = () => { if (session.pending.get(url) === created) session.pending.delete(url) }
    created.promise = Promise.resolve().then(() => fetchWithRetry(url, token, created.controller.signal)).then(data => {
      created.settled = true
      removePending()
      const previous = session.cache.get(url)
      if (!hasMedia(data) && previous?.data && hasMedia(previous.data) && Date.now() < previous.staleUntil) {
        previous.expiresAt = Date.now() + 60_000
        return previous.data
      }
      if (!session.cache.has(url) && session.cache.size >= MAX_CACHE_ENTRIES) session.cache.delete(session.cache.keys().next().value as string)
      // Пустой ответ сервер уже держит в негативном кэше 5 минут; на клиенте
      // повторяем не чаще раза в минуту, чтобы не дёргать сеть на каждый ре-рендер.
      const ttl = data.unavailable ? 60_000 : hasMedia(data) || data.description ? 300_000 : 60_000
      session.cache.set(url, { data, expiresAt: Date.now() + ttl, staleUntil: Date.now() + (hasMedia(data) ? 24 * 60 * 60 * 1000 : ttl) })
      return data
    }, error => { created.settled = true; removePending(); throw error })
    session.pending.set(url, created)
    job = created
  }
  const shared = job
  shared.consumers++
  return new Promise((resolve, reject) => {
    let finished = false
    const release = () => {
      if (finished) return
      finished = true
      signal?.removeEventListener('abort', abort)
      shared.consumers--
      if (!shared.settled && shared.consumers === 0) {
        shared.controller.abort()
        if (session.pending.get(url) === shared) session.pending.delete(url)
      }
    }
    const abort = () => { release(); reject(abortError()) }
    signal?.addEventListener('abort', abort, { once: true })
    shared.promise.then(data => { if (!finished) { release(); resolve(data) } }, error => { if (!finished) { release(); reject(error) } })
    if (signal?.aborted) abort()
  })
}

export function resetLinkPreviewCacheForTests(): void {
  sessions.forEach(session => session.pending.forEach(job => job.controller.abort()))
  sessions.clear()
}
