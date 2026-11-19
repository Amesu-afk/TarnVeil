import { lookup } from 'node:dns/promises'
import { request as httpRequest, type RequestOptions as HttpRequestOptions } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import { isIP } from 'node:net'
import { AsyncLocalStorage } from 'node:async_hooks'

// Large sites (YouTube, marketplaces) put their metadata late in a bloated
// <head>, so the limit is generous; streaming still stops at </head> early.
const MAX_HTML_BYTES = 2 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3
const IMAGE_TYPES = new Set(['image/avif', 'image/bmp', 'image/gif', 'image/jpeg', 'image/png', 'image/webp'])
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg'])
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; TarnVeilLinkBot/1.0)'
// Google's public sharing endpoint serves its OG card to social-preview
// crawlers. Keep our identity in the compatible profile used only for it.
const GOOGLE_PREVIEW_USER_AGENT = 'Twitterbot/1.0 TarnVeilLinkBot/1.0'

// Верхний предел для картинки/видео превью. Клиент грузит медиа напрямую с
// чужого домена, поэтому единственный момент, когда мы можем отказаться от
// многомегабайтного файла, — обнаружение: проверяем Content-Length до показа.
const MAX_MEDIA_BYTES = 8 * 1024 * 1024
const MEDIA_PROBE_TTL_MS = 10 * 60 * 1000
const mediaProbes = new Map<string, { ok: boolean; expiresAt: number }>()
const dnsCache = new Map<string, { addresses: { address: string; family: number }[]; expiresAt: number }>()
const DNS_CACHE_TTL_MS = 60 * 1000
const DNS_CACHE_MAX = 200
// Один разбор ссылки не должен превращаться в десятки DNS-запросов: страница
// может предложить десяток кандидатов картинок, каждый из которых раньше стоил
// отдельного lookup. Считаем настоящие lookup-ы, кэш их не расходует.
const dnsBudget = new AsyncLocalStorage<{ lookups: number; max: number }>()
const MAX_DNS_LOOKUPS_PER_PREVIEW = 12

// Кэши живут на уровне процесса; тестам нужен чистый старт между сценариями.
export function resetLinkPreviewCaches(): void {
  dnsCache.clear()
  mediaProbes.clear()
}

export type LinkPreviewData = {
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

function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.').map(Number)
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b, c] = octets
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  )
}

function ipv4FromHextets(high: number, low: number): string {
  return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`
}

// node:net умеет распознать IPv6, но не раскрывает его 128-битное представление.
// Оно нужно, чтобы не пропустить IPv4-адрес, спрятанный в ::/96, ::ffff:0:0/96
// или NAT64-префиксе. Любая ошибка разбора остаётся fail-closed в isPrivateAddress.
function parseIpv6Hextets(address: string): number[] | null {
  let normalized = address
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':')
    const ipv4 = lastColon === -1 ? '' : normalized.slice(lastColon + 1)
    if (isIP(ipv4) !== 4) return null
    const octets = ipv4.split('.').map(Number)
    normalized = `${normalized.slice(0, lastColon)}:${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`
  }

  const halves = normalized.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (left.some((part) => !/^[0-9a-f]{1,4}$/i.test(part)) || right.some((part) => !/^[0-9a-f]{1,4}$/i.test(part))) return null

  const explicitCount = left.length + right.length
  if ((halves.length === 1 && explicitCount !== 8) || (halves.length === 2 && explicitCount >= 8)) return null
  const fill = halves.length === 2 ? 8 - explicitCount : 0
  const values = [...left, ...Array(fill).fill('0'), ...right].map((part) => Number.parseInt(part, 16))
  return values.length === 8 ? values : null
}

function embeddedIpv4FromIpv6(address: string): string | null {
  const groups = parseIpv6Hextets(address)
  if (!groups) return null
  const startsWithZeroes = (count: number) => groups.slice(0, count).every((group) => group === 0)

  // 6to4 (2002::/16) carries the IPv4 destination in the next two hextets.
  // Without this a request to 2002:7f00:1:: silently reached 127.0.0.1.
  if (groups[0] === 0x2002) return ipv4FromHextets(groups[1], groups[2])
  // Teredo (2001::/32): the last 32 bits are the client IPv4, XORed with 0xffff.
  // The relay/server hextets are not the destination and are not checked.
  if (groups[0] === 0x2001 && groups[1] === 0) {
    return ipv4FromHextets(groups[6] ^ 0xffff, groups[7] ^ 0xffff)
  }
  // IPv4-compatible ::/96 and IPv4-mapped ::ffff:0:0/96.
  if (startsWithZeroes(6) || (startsWithZeroes(5) && groups[5] === 0xffff)) {
    return ipv4FromHextets(groups[6], groups[7])
  }
  // Deprecated IPv4-translated ::ffff:0:0/96 form, still accepted by some stacks.
  if (startsWithZeroes(4) && groups[4] === 0xffff && groups[5] === 0) {
    return ipv4FromHextets(groups[6], groups[7])
  }
  // RFC 6052 well-known and local-use NAT64 prefixes. A private embedded IPv4
  // target must remain private even when DNS/networking presents it as IPv6.
  const nat64 =
    groups[0] === 0x64 &&
    groups[1] === 0xff9b &&
    (groups[2] === 0 || groups[2] === 1) &&
    groups.slice(3, 6).every((group) => group === 0)
  return nat64 ? ipv4FromHextets(groups[6], groups[7]) : null
}

export function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0]
  const family = isIP(normalized)
  if (family === 4) return isPrivateIpv4(normalized)
  if (family !== 6) return true
  const embeddedIpv4 = embeddedIpv4FromIpv6(normalized)
  if (embeddedIpv4) return isPrivateIpv4(embeddedIpv4)
  const groups = parseIpv6Hextets(normalized)
  // 100::/64 — discard-only prefix (RFC 6666), never a real destination.
  if (groups && groups[0] === 0x100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true
  return (
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    /^fe[89abcdef]/.test(normalized) ||
    normalized.startsWith('ff') ||
    normalized.startsWith('2001:db8:') ||
    normalized.startsWith('2001:10:')
  )
}

function parseWebUrl(input: string): URL {
  const target = new URL(input)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('Unsupported URL protocol')
  if (target.username || target.password) throw new Error('Credentials in URL are not allowed')
  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Local hostname is not allowed')
  }
  return target
}

async function resolvePublicAddress(target: URL, deadline: number) {
  const hostname = target.hostname.replace(/^\[|\]$/g, '')
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Preview request timed out')

  const now = Date.now()
  const cached = dnsCache.get(hostname)
  const addresses = cached && cached.expiresAt > now
    ? cached.addresses
    : await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
        const budget = dnsBudget.getStore()
        if (budget && budget.lookups >= budget.max) {
          reject(new Error('DNS lookup budget for this preview is exhausted'))
          return
        }
        if (budget) budget.lookups += 1
        const timer = setTimeout(() => reject(new Error('DNS lookup timed out')), remaining)
        lookup(hostname, { all: true, verbatim: true }).then(
          (result) => {
            clearTimeout(timer)
            dnsCache.set(hostname, { addresses: result, expiresAt: Date.now() + DNS_CACHE_TTL_MS })
            if (dnsCache.size > DNS_CACHE_MAX) {
              const oldest = dnsCache.keys().next().value
              if (oldest !== undefined) dnsCache.delete(oldest)
            }
            resolve(result)
          },
          (error) => {
            clearTimeout(timer)
            reject(error)
          }
        )
      })

  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error('Private or unresolved address is not allowed')
  }
  return addresses.find((entry) => entry.family === 4) ?? addresses[0]
}

// HEAD — самый дешёвый способ узнать размер и тип медиа до того, как оно
// попадёт в карточку. Если сервер не отдаёт длину, оставляем ссылку: наличие
// Content-Length не гарантировано, а скачивать файл ради проверки дороже.
async function mediaWithinLimits(target: URL, deadline: number): Promise<boolean> {
  const now = Date.now()
  const cached = mediaProbes.get(target.toString())
  if (cached && cached.expiresAt > now) return cached.ok
  const resolved = await resolvePublicAddress(target, deadline)
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Preview request timed out')
  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest
  const ok = await new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const req = requester({
      hostname: resolved.address,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: 'HEAD',
      servername: isIP(target.hostname.replace(/^\[|\]$/g, '')) ? undefined : target.hostname,
      headers: {
        Host: target.host,
        Accept: 'image/*,video/*',
        'User-Agent': DEFAULT_USER_AGENT
      }
    }, (response) => {
      const length = Number(response.headers['content-length'] ?? 0)
      const type = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      response.resume()
      const typeOk = !type || type.startsWith('image/') || type.startsWith('video/') || type === 'application/octet-stream'
      finish(typeOk && (!Number.isFinite(length) || length <= MAX_MEDIA_BYTES))
    })
    const timer = setTimeout(() => req.destroy(new Error('Media probe timed out')), remaining)
    req.on('error', () => finish(false))
    req.end()
  })
  mediaProbes.set(target.toString(), { ok, expiresAt: now + MEDIA_PROBE_TTL_MS })
  if (mediaProbes.size > 500) {
    const oldest = mediaProbes.keys().next().value
    if (oldest !== undefined) mediaProbes.delete(oldest)
  }
  return ok
}

type FetchResult = { finalUrl: URL } & (
  | { kind: 'html'; html: string }
  | { kind: 'json'; html: string }
  | { kind: 'image'; contentType: string }
  | { kind: 'video'; contentType: string }
)
type ResponseResult = { html?: string; redirect?: URL; media?: 'image' | 'video'; contentType?: string }

function decodePreviewBody(bytes: Buffer, contentType: string): string {
  const declared = contentType.match(/charset\s*=\s*["']?\s*([a-z0-9._-]+)/i)?.[1]
    ?? bytes.subarray(0, 2048).toString('latin1').match(/<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i)?.[1]
  try {
    return new TextDecoder(declared || 'utf-8').decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

async function fetchPreview(target: URL, deadline: number, redirectsLeft: number, userAgent = DEFAULT_USER_AGENT, format: 'html' | 'json' = 'html', body?: string): Promise<FetchResult> {
  const resolved = await resolvePublicAddress(target, deadline)
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Preview request timed out')

  const options: HttpRequestOptions & HttpsRequestOptions = {
    hostname: resolved.address,
    port: target.port || undefined,
    path: `${target.pathname}${target.search}`,
    method: body === undefined ? 'GET' : 'POST',
    servername: isIP(target.hostname.replace(/^\[|\]$/g, '')) ? undefined : target.hostname,
    headers: {
      Host: target.host,
      Accept: format === 'json' ? 'application/json' : userAgent === GOOGLE_PREVIEW_USER_AGENT ? 'text/html' : 'text/html,application/xhtml+xml,image/*,video/mp4,video/webm',
      'User-Agent': userAgent,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
    }
  }
  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest

  const result = await new Promise<ResponseResult>((resolve, reject) => {
    let settled = false
    const finish = (value: ResponseResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    const req = requester(options, (response) => {
      const status = response.statusCode ?? 0
      const location = response.headers.location
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        response.resume()
        // Public provider queries have one fixed endpoint. Never forward a
        // POST body to a redirect supplied by a third party.
        if (body !== undefined) { fail(new Error('Unexpected preview API redirect')); return }
        try {
          finish({ redirect: parseWebUrl(new URL(location, target).toString()) })
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Invalid redirect'))
        }
        return
      }
      if (status < 200 || status >= 300) {
        response.resume()
        fail(new Error(`Preview returned HTTP ${status}`))
        return
      }

      const contentType = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (format === 'html' && (IMAGE_TYPES.has(contentType) || VIDEO_TYPES.has(contentType))) {
        // Для медиа достаточно заголовков: не скачиваем весь файл на сервер превью.
        finish({ media: IMAGE_TYPES.has(contentType) ? 'image' : 'video', contentType })
        response.destroy()
        return
      }
      if (format === 'json' ? contentType !== 'application/json' : contentType !== 'text/html' && contentType !== 'application/xhtml+xml') {
        response.resume()
        fail(new Error('Unsupported preview content type'))
        return
      }
      const declaredSize = Number(response.headers['content-length'] ?? 0)
      if (format === 'json' && Number.isFinite(declaredSize) && declaredSize > MAX_HTML_BYTES) {
        response.resume()
        fail(new Error('Preview response is too large'))
        return
      }

      const chunks: Buffer[] = []
      let size = 0
      let done = false
      let canStopAtHead = format === 'html' && body === undefined
      let tail = ''
      const collect = () => decodePreviewBody(Buffer.concat(chunks), String(response.headers['content-type'] ?? ''))
      const stop = (tooLarge = false) => {
        if (done) return
        done = true
        if (tooLarge && format === 'json') {
          fail(new Error('Preview response is too large'))
          response.resume()
          return
        }
        // Large pages often put valid metadata in the head. Read a bounded
        // prefix instead of discarding the card because of the page's size.
        finish({ html: collect() })
        response.destroy()
      }
      response.on('data', (chunk: Buffer) => {
        if (done) return
        const remainingBytes = MAX_HTML_BYTES - size
        if (chunk.length >= remainingBytes) {
          chunks.push(chunk.subarray(0, remainingBytes))
          size = MAX_HTML_BYTES
          stop(format === 'json')
          return
        }
        chunks.push(chunk)
        size += chunk.length
        if (canStopAtHead) {
          // Keep a little overlap so a tag split between chunks is still found.
          tail += chunk.toString('latin1')
          if (/<\/head\s*>/i.test(tail)) {
            // With a declared cover the head is all we need. Pages without one
            // still get their article media from the body (contentMedia).
            if (hasImageMetadata(collect())) stop()
            else canStopAtHead = false
          }
          tail = tail.slice(-64)
        }
      })
      response.on('end', () => { if (!done) { done = true; finish({ html: collect() }) } })
      response.on('error', fail)
    })
    const timer = setTimeout(() => req.destroy(new Error('Preview request timed out')), remaining)
    req.on('error', fail)
    req.end(body)
  })

  if (result.redirect) {
    if (redirectsLeft <= 0) throw new Error('Too many redirects')
    return fetchPreview(result.redirect, deadline, redirectsLeft - 1, userAgent, format)
  }
  if (result.media && result.contentType) return { kind: result.media, contentType: result.contentType, finalUrl: target }
  if (result.html === undefined) throw new Error('Empty preview response')
  return { kind: format, html: result.html, finalUrl: target }
}

function decodeHtml(value: string): string {
  const named: Record<string, string> = {
    quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', amp: '&',
    ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®'
  }
  return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi, (entity: string, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name) return named[name.toLowerCase()] ?? entity
    const codePoint = Number.parseInt(hex ?? decimal ?? '', hex ? 16 : 10)
    return codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
      ? String.fromCodePoint(codePoint) : '\ufffd'
  })
}

function htmlAttribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

function metadataText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return decodeHtml(value).replace(/\s+/g, ' ').trim() || undefined
}

function metaContent(html: string, name: string): string | undefined {
  for (const tag of html.match(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const key = htmlAttribute(tag, 'property') ?? htmlAttribute(tag, 'name') ?? htmlAttribute(tag, 'itemprop')
    if (key?.toLowerCase() !== name) continue
    const value = metadataText(htmlAttribute(tag, 'content'))
    if (value) return value
  }
  return undefined
}

// True when the <head> already declares a cover image, so the page body is not
// needed. Pages without one must still be read for article media.
function hasImageMetadata(html: string): boolean {
  return /(?:property|name|itemprop)\s*=\s*["'](?:og:image(?::url|:secure_url)?|twitter:image(?::src)?|image|thumbnailurl|thumbnail)["']/i.test(html)
    || /<link\b[^>]*\brel\s*=\s*["']image_src["']/i.test(html)
}

function structuredPreview(html: string): Pick<LinkPreviewData, 'title' | 'description' | 'image' | 'video' | 'videoType'> {
  const pending: unknown[] = []
  for (const script of html.matchAll(/<script\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (pending.length >= 20) break
    if (htmlAttribute(script[1], 'type')?.toLowerCase() !== 'application/ld+json') continue
    try { pending.push(JSON.parse(script[2]) as unknown) } catch { /* Malformed page data is optional. */ }
  }
  const nodes: Record<string, unknown>[] = []
  let visited = 0
  while (pending.length && visited++ < 256 && nodes.length < 128) {
    const value = pending.shift()
    if (Array.isArray(value)) { pending.push(...value.slice(0, Math.max(0, 128 - pending.length))); continue }
    if (!value || typeof value !== 'object') continue
    const node = value as Record<string, unknown>
    nodes.push(node)
    if (node['@graph']) pending.push(node['@graph'])
    if (node.mainEntity) pending.push(node.mainEntity)
  }
  const byId = new Map(nodes.filter(node => typeof node['@id'] === 'string').map(node => [node['@id'] as string, node]))
  const imageUrl = (value: unknown, depth = 0): string | undefined => {
    if (depth > 3) return undefined
    if (typeof value === 'string') return value
    if (Array.isArray(value)) {
      for (const candidate of value.slice(0, 10)) { const result = imageUrl(candidate, depth + 1); if (result) return result }
    } else if (value && typeof value === 'object') {
      const node = value as Record<string, unknown>
      if (typeof node.url === 'string') return node.url
      if (typeof node.contentUrl === 'string') return node.contentUrl
      if (typeof node['@id'] === 'string') return imageUrl(byId.get(node['@id']), depth + 1)
    }
    return undefined
  }
  let best: ReturnType<typeof structuredPreview> = {}
  let bestScore = 0
  for (const node of nodes) {
    const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']]
    const content = types.some(type => typeof type === 'string' && /^(?:.*Article|BlogPosting|Product|Movie|TVSeries|TVEpisode|Book|VideoObject|CreativeWork|Person)$/.test(type))
    const page = types.includes('WebPage')
    if (!content && !page) continue
    const title = metadataText(node.headline) ?? metadataText(node.name)
    const description = metadataText(node.description)
    const image = imageUrl(node.image) ?? imageUrl(node.thumbnailUrl)
    const video = types.includes('VideoObject') ? metadataText(node.contentUrl) : undefined
    const videoType = video ? metadataText(node.encodingFormat) : undefined
    const score = (content ? 10 : 1) + Number(!!title) + Number(!!description) + Number(!!image) + Number(!!video)
    if (score > bestScore && (title || description || image || video)) { best = { title, description, image, video, videoType }; bestScore = score }
  }
  return best
}

function srcsetUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  // The last candidate is normally the highest-density/largest rendition.
  const candidates = value.split(/,\s+/).map(part => part.trim().split(/\s+/)[0]).filter(Boolean)
  return candidates[candidates.length - 1]
}

function imgSource(tag: string): string | undefined {
  // Lazy-loaded markup usually keeps a placeholder in src and the real file in
  // data-src/data-srcset, so the lazy variants must win.
  for (const name of ['data-src', 'data-original', 'data-lazy-src', 'data-url', 'srcset', 'data-srcset']) {
    const value = metadataText(name.includes('srcset') ? srcsetUrl(htmlAttribute(tag, name)) : htmlAttribute(tag, name))
    if (value && !/^(?:data|blob):/i.test(value)) return value
  }
  const src = metadataText(htmlAttribute(tag, 'src'))
  return src && !/^(?:data|blob):/i.test(src) ? src : undefined
}

// A page can declare its lead media directly in its main/article content,
// without OG tags. Do not pick navigation logos, avatars or small UI icons.
function contentMedia(html: string): Pick<LinkPreviewData, 'image'> {
  const content = html.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i)?.[1]
    ?? html.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1]
  if (!content) return {}
  for (const match of content.matchAll(/<video\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/video\s*>/gi)) {
    const image = metadataText(htmlAttribute(match[1], 'poster'))
    // A site's lead poster is useful even when arbitrary video sources are not
    // supported by the chat player/CSP. Only declared OG/Twitter streams play.
    if (image) return { image }
  }
  for (const tag of content.match(/<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi) ?? []) {
    const label = `${htmlAttribute(tag, 'class') ?? ''} ${htmlAttribute(tag, 'id') ?? ''} ${htmlAttribute(tag, 'alt') ?? ''}`
    if (/\b(?:avatar|logo|icon|badge|advertisement|tracking|sprite|emoji)\b/i.test(label)) continue
    const width = Number(htmlAttribute(tag, 'width')), height = Number(htmlAttribute(tag, 'height'))
    // Sites often size article images with CSS and omit width/height entirely.
    // Only reject an element that explicitly declares a small thumbnail size.
    if (width > 0 && height > 0 && width < 200 && height < 150 && htmlAttribute(tag, 'itemprop') !== 'image') continue
    const image = imgSource(tag)
    if (!image || /\.svg(?:[?#]|$)/i.test(image)) continue
    if (/(?:^|[/_.-])(?:logo|avatar|icon|sprite|emoji|pixel|tracking|spacer|blank|1x1)(?:[/_.-]|$)/i.test(image)) continue
    return { image }
  }
  return {}
}

function redditPost(target: URL): { permalink: URL; subreddit: string; id: string } | undefined {
  if (!['reddit.com', 'www.reddit.com', 'old.reddit.com', 'new.reddit.com', 'm.reddit.com'].includes(target.hostname.toLowerCase()) || target.port) return undefined
  const path = target.pathname.match(/^\/r\/([a-z0-9_]+)\/comments\/([a-z0-9]+)(?:\/([^/]*))?\/?$/i)
  if (!path) return undefined
  return { permalink: new URL(target.pathname, 'https://www.reddit.com'), subreddit: path[1], id: path[2] }
}

function redditScreenviewPost(html: string): { url?: string; type?: string } {
  const tag = html.match(/<shreddit-screenview-data\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/i)?.[0]
  const value = tag ? htmlAttribute(tag, 'data') : undefined
  if (!value) return {}
  try {
    // The attribute is HTML-escaped JSON (its own quotes are entities).
    const data = JSON.parse(decodeHtml(value)) as { post?: { url?: unknown; type?: unknown } }
    return {
      url: typeof data.post?.url === 'string' ? data.post.url : undefined,
      type: typeof data.post?.type === 'string' ? data.post.type : undefined
    }
  } catch {
    return {}
  }
}

function redditImage(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const target = new URL(value)
    return ['i.redd.it', 'preview.redd.it'].includes(target.hostname.toLowerCase()) ? target.toString() : undefined
  } catch {
    return undefined
  }
}

function redditInlineImage(html: string): string | undefined {
  for (const match of html.matchAll(/https:\/\/(?:i|preview)\.redd\.it\/[^"'\s<>\\]+/gi)) {
    const image = redditImage(metadataText(match[0]))
    if (image) return image
  }
  return undefined
}

// External-preview URLs are signed for Reddit's own clients and return 403 to
// everyone else, which used to leave a black poster box in the chat.
function redditUsableMedia(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    return new URL(value).hostname.toLowerCase() === 'external-preview.redd.it' ? undefined : value
  } catch {
    return undefined
  }
}

function redditVideoPreview(player: string): string | undefined {
  const short = metadataText(htmlAttribute(player, 'preview'))
  if (short) return short
  const seek = metadataText(htmlAttribute(player, 'data-seek-preview-url'))
  if (seek) return seek
  const packaged = htmlAttribute(player, 'packaged-media-json')
  if (!packaged) return undefined
  try {
    const data = JSON.parse(decodeHtml(packaged)) as {
      playbackMp4s?: { permutations?: Array<{ source?: { url?: unknown; dimensions?: { height?: unknown } } }> }
    }
    const candidates: { url: string; height: number }[] = []
    for (const item of data.playbackMp4s?.permutations ?? []) {
      const url = item?.source?.url
      if (typeof url !== 'string' || !/\.mp4(?:[?#]|$)/i.test(url)) continue
      const height = Number(item?.source?.dimensions?.height)
      candidates.push({ url, height: Number.isFinite(height) ? height : 0 })
    }
    // This clip is only a frame source before the official player starts.
    return candidates.sort((a, b) => a.height - b.height)[0]?.url
  } catch {
    return undefined
  }
}

function redditArchiveImage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const image = new URL(value)
    return /^(?:i|preview|cf\.preview)\.redd\.it$/i.test(image.hostname) ? image.toString() : undefined
  } catch {
    return undefined
  }
}

function redditArchiveMedia(record: Record<string, unknown>): { image?: string; video?: string } {
  let image = redditArchiveImage(record.url) ?? redditArchiveImage(record.url_overridden_by_dest)
  if (!image) {
    const preview = record.preview as { images?: Array<{ source?: { url?: unknown } }> } | undefined
    image = redditArchiveImage(preview?.images?.[0]?.source?.url)
  }
  if (!image && record.media_metadata && typeof record.media_metadata === 'object') {
    // Gallery posts keep their renditions in media_metadata keyed by media id.
    for (const item of Object.values(record.media_metadata as Record<string, unknown>)) {
      const media = item as { s?: { u?: unknown; gif?: unknown }; p?: Array<{ u?: unknown }> }
      image = redditArchiveImage(media.s?.gif) ?? redditArchiveImage(media.s?.u) ?? redditArchiveImage(media.p?.[media.p.length - 1]?.u)
      if (image) break
    }
  }
  for (const key of ['secure_media', 'media']) {
    const media = record[key] as { reddit_video?: { scrubber_media_url?: unknown; fallback_url?: unknown } } | undefined
    const video = media?.reddit_video?.scrubber_media_url ?? media?.reddit_video?.fallback_url
    if (typeof video === 'string' && /\.mp4(?:[?#]|$)/i.test(video)) return { image, video }
  }
  return { image }
}

async function redditArchivePreview(
  post: NonNullable<ReturnType<typeof redditPost>>,
  deadline: number
): Promise<Pick<LinkPreviewData, 'title' | 'image' | 'video' | 'videoType' | 'embed'>> {
  // Reddit blocks its embed page from some datacenter IPs. The public archive
  // mirrors the same public post metadata and remains reachable from there.
  const endpoint = new URL('https://arctic-shift.photon-reddit.com/api/posts/ids')
  endpoint.searchParams.set('ids', post.id)
  const response = await fetchPreview(endpoint, deadline, MAX_REDIRECTS, DEFAULT_USER_AGENT, 'json')
  if (response.kind !== 'json') return {}
  const parsed: unknown = JSON.parse(response.html)
  const records = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as { data?: unknown }).data
    : undefined
  const record = Array.isArray(records) && records[0] && typeof records[0] === 'object'
    ? records[0] as Record<string, unknown>
    : undefined
  if (!record) return {}
  const title = metadataText(record.title)
  const media = redditArchiveMedia(record)
  const embed = media.video ? `https://www.redditmedia.com/mediaembed/${post.id}` : undefined
  return { title, image: media.image, video: media.video, videoType: media.video ? 'video/mp4' : undefined, embed }
}

async function redditPreview(post: NonNullable<ReturnType<typeof redditPost>>, deadline: number): Promise<LinkPreviewData | undefined> {
  // oEmbed omits video and sometimes even the thumbnail. Reddit's official
  // public embed page exposes the media without requiring a logged-in session.
  const endpoint = new URL('/oembed', post.permalink)
  endpoint.searchParams.set('url', post.permalink.toString())
  const embedPage = new URL(post.permalink.pathname, 'https://embed.reddit.com')
  embedPage.searchParams.set('embed', 'true')
  const [oembed, page] = await Promise.allSettled([
    fetchPreview(endpoint, deadline, MAX_REDIRECTS, DEFAULT_USER_AGENT, 'json'),
    fetchPreview(embedPage, deadline, MAX_REDIRECTS)
  ])
  let title: string | undefined
  let thumbnail: string | undefined
  if (oembed.status === 'fulfilled' && oembed.value.kind === 'json') {
    try {
      const data: unknown = JSON.parse(oembed.value.html)
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        title = metadataText((data as Record<string, unknown>).title)
        thumbnail = redditUsableMedia(metadataText((data as Record<string, unknown>).thumbnail_url))
      }
    } catch { /* The embed page can still supply the media. */ }
  }
  const pageBlocked = page.status === 'rejected'
  let embed: string | undefined
  let previewVideo: string | undefined
  if (page.status === 'fulfilled' && page.value.kind === 'html') {
    const html = page.value.html
    const postData = redditScreenviewPost(html)
    title ??= metaContent(html, 'og:title') ?? metadataText(html.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i)?.[1]?.replace(/<[^>]+>/g, ' '))
    const player = html.match(/<shreddit-player\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/i)?.[0]
    if (player) {
      thumbnail = redditUsableMedia(metadataText(htmlAttribute(player, 'poster'))) ?? thumbnail
      previewVideo = redditVideoPreview(player)
      // Use Reddit's complete audio/video player, not its silent DASH MP4.
      // This URL is constructed here; never return arbitrary page iframe HTML.
      embed = `https://www.redditmedia.com/mediaembed/${post.id}`
    }
    thumbnail ??= (postData.type === 'image' ? redditImage(postData.url) : undefined)
      ?? redditInlineImage(html)
      ?? metaContent(html, 'og:image')
      ?? contentMedia(html).image
  }
  let image = await publicMediaUrl(thumbnail, embedPage, deadline)
  let archive: Pick<LinkPreviewData, 'title' | 'image' | 'video' | 'videoType' | 'embed'> = {}
  if (!image && !embed && pageBlocked && Date.now() < deadline) {
    try {
      archive = await redditArchivePreview(post, Math.min(deadline, Date.now() + 2000))
    } catch { /* The text card still works without the archive. */ }
  }
  image ??= await publicMediaUrl(archive.image, embedPage, deadline)
  const resolvedEmbed = embed ?? archive.embed
  const video = resolvedEmbed
    ? await publicMediaUrl(previewVideo ?? archive.video, embedPage, deadline)
    : undefined
  const resolvedTitle = title ?? archive.title
  if (!resolvedTitle && !image && !resolvedEmbed) return undefined
  return {
    title: resolvedTitle?.slice(0, 300),
    site: `Reddit · r/${post.subreddit}`.slice(0, 100),
    image,
    video,
    videoType: video ? 'video/mp4' : undefined,
    embed: resolvedEmbed
  }
}

function restrictedSite(target: URL): string | undefined {
  if (target.port) return undefined
  return ({ 'dns-shop.ru': 'DNS', 'www.dns-shop.ru': 'DNS', 'ozon.ru': 'Ozon', 'www.ozon.ru': 'Ozon', 'nexusmods.com': 'Nexus Mods', 'www.nexusmods.com': 'Nexus Mods', 'next.nexusmods.com': 'Nexus Mods' } as Record<string, string>)[target.hostname.toLowerCase()]
}

function nexusMod(target: URL): { game: string; id: string } | undefined {
  if (!['nexusmods.com', 'www.nexusmods.com', 'next.nexusmods.com'].includes(target.hostname.toLowerCase()) || target.port) return undefined
  const path = target.pathname.match(/^\/([a-z0-9][a-z0-9_-]{0,99})\/mods\/([1-9][0-9]{0,9})\/?$/i)
  return path ? { game: path[1].toLowerCase(), id: path[2] } : undefined
}

async function nexusPreview(post: NonNullable<ReturnType<typeof nexusMod>>, deadline: number): Promise<LinkPreviewData | undefined> {
  // The official anonymous catalogue exposes public mod metadata even when
  // the HTML page requires a browser challenge. No user keys or cookies.
  const endpoint = new URL('https://api.nexusmods.com/v2/graphql')
  const query = async (document: string, variables: Record<string, string>): Promise<Record<string, unknown> | undefined> => {
    const result = await fetchPreview(endpoint, deadline, 0, DEFAULT_USER_AGENT, 'json', JSON.stringify({ query: document, variables }))
    if (result.kind !== 'json') return undefined
    const parsed: unknown = JSON.parse(result.html)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.errors) return undefined
    const data = record.data
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined
  }
  const gameData = await query('query PreviewGame($domain: String!) { game(domainName: $domain) { id domainName name } }', { domain: post.game })
  const game = gameData?.game as { id?: unknown; domainName?: unknown; name?: unknown } | undefined
  if (game?.domainName !== post.game || !/^[1-9][0-9]{0,9}$/.test(String(game?.id))) return undefined
  const modData = await query('query PreviewMod($game: ID!, $mod: ID!) { mod(gameId: $game, modId: $mod) { modId name summary pictureUrl game { domainName } } }', { game: String(game.id), mod: post.id })
  const mod = modData?.mod as { modId?: unknown; name?: unknown; summary?: unknown; pictureUrl?: unknown; game?: { domainName?: unknown } } | undefined
  if (String(mod?.modId) !== post.id || mod?.game?.domainName !== post.game) return undefined
  const title = metadataText(mod.name)
  if (!title) return undefined
  const description = metadataText(mod.summary)
  const image = await publicMediaUrl(metadataText(mod.pictureUrl), endpoint, deadline)
  const gameName = metadataText(game.name)
  return { title: title.slice(0, 300), description: description?.slice(0, 1000), image, site: `Nexus Mods${gameName ? ` :: ${gameName}` : ''}`.slice(0, 100) }
}

function googleSearchPreview(target: URL): { url: URL; query: string; images: boolean } | undefined {
  if (!['google.com', 'www.google.com', 'google.ru', 'www.google.ru'].includes(target.hostname.toLowerCase()) || target.port || target.pathname !== '/search') return undefined
  const query = target.searchParams.get('q')?.trim()
  if (!query) return undefined
  const url = new URL('/knowledgegraphshares', target)
  url.protocol = 'https:'
  url.searchParams.set('q', query)
  const images = target.searchParams.get('udm') === '2' || target.searchParams.get('tbm') === 'isch'
  // udm/tbm choose the original results view, not the public sharing-card format.
  for (const name of ['hl', 'lr', 'kgmid']) {
    const value = target.searchParams.get(name)
    if (value) url.searchParams.set(name, value)
  }
  return { url, query, images }
}

export function linkPreviewCacheKey(input: string): string {
  const target = parseWebUrl(input)
  // #fragment никогда не уходит на сервер и не меняет карточку: два сообщения с
  // одной ссылкой и разными якорями должны попадать в одну запись кэша.
  target.hash = ''
  const google = googleSearchPreview(target)
  return google ? `${google.url.toString()}#${google.images ? 'images' : 'search'}` : target.toString()
}

function googleBrandImage(value: string | undefined, base: URL): boolean {
  if (!value) return false
  try {
    const source = new URL(value, base)
    return /^(?:www\.)?google\.(?:com|ru)$|(?:^|\.)gstatic\.com$/i.test(source.hostname) && /\/images\/branding\//i.test(source.pathname)
  } catch { return false }
}

async function publicMediaUrl(value: string | undefined, base: URL, deadline: number): Promise<string | undefined> {
  if (!value) return undefined
  try {
    const target = parseWebUrl(new URL(value, base).toString())
    if (target.toString().length > 2048) return undefined
    await resolvePublicAddress(target, deadline)
    if (!(await mediaWithinLimits(target, deadline))) return undefined
    return target.toString()
  } catch {
    return undefined
  }
}

async function firstPublicImage(values: (string | undefined)[], base: URL, deadline: number, google = false): Promise<string | undefined> {
  for (const value of new Set(values)) {
    if (!value || google && googleBrandImage(value, base)) continue
    const image = await publicMediaUrl(value, base, deadline)
    if (image) return image
  }
  return undefined
}

function googleResultImages(html: string, base: URL): string[] {
  const images: string[] = []
  for (const tag of html.match(/<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi) ?? []) {
    for (const name of ['data-src', 'src']) {
      const value = metadataText(htmlAttribute(tag, name))
      if (!value) continue
      try {
        const image = new URL(value, base)
        // Only actual result thumbnails, never arbitrary result-page links,
        // logos, tracking pixels, inline scripts or base64 data.
        if (/^encrypted-tbn\d+\.gstatic\.com$/i.test(image.hostname) && image.pathname === '/images') images.push(image.toString())
      } catch { /* Optional result thumbnail. */ }
    }
    if (images.length >= 5) break
  }
  return images
}

export async function fetchLinkPreview(input: string): Promise<LinkPreviewData> {
  // Бюджет на весь разбор одной ссылки: reddit/google/og-кандидаты делят его
  // между собой, поэтому страница не может заставить нас сделать сотню DNS-
  // запросов одним сообщением.
  return dnsBudget.run({ lookups: 0, max: MAX_DNS_LOOKUPS_PER_PREVIEW }, () => fetchLinkPreviewInner(input))
}

async function fetchLinkPreviewInner(input: string): Promise<LinkPreviewData> {
  const initialUrl = parseWebUrl(input)
  const deadline = Date.now() + REQUEST_TIMEOUT_MS
  const google = googleSearchPreview(initialUrl)
  const reddit = redditPost(initialUrl)
  const nexus = nexusMod(initialUrl)
  let result: FetchResult | undefined
  if (reddit) {
    try {
      const preview = await redditPreview(reddit, Math.min(deadline, Date.now() + 3500))
      if (preview) return preview
    } catch { /* Keep the regular page as fallback when the embed is unavailable. */ }
  }
  if (nexus) {
    try {
      const preview = await nexusPreview(nexus, Math.min(deadline, Date.now() + 2500))
      if (preview) return preview
    } catch { /* The ordinary page/restriction card remains the fallback. */ }
  }
  if (google) {
    const sharingUrl = new URL(google.url)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const sharing = await fetchPreview(sharingUrl, Math.min(deadline, Date.now() + 2000), MAX_REDIRECTS, GOOGLE_PREVIEW_USER_AGENT)
        if (sharing.kind !== 'html') { result = sharing; break }
        const image = metaContent(sharing.html, 'og:image')
        if (metaContent(sharing.html, 'og:title') || image) {
          // Some regional cards expose only the Google logo for an English
          // query. Try the English card if the link specifies no language.
          if (!result || (image && !googleBrandImage(image, sharing.finalUrl))) result = sharing
          if (image && !googleBrandImage(image, sharing.finalUrl)) break
          if (sharingUrl.searchParams.has('hl')) break
          sharingUrl.searchParams.set('hl', 'en')
          continue
        }
        // The sharing endpoint can briefly return only a doctype while its
        // card is being generated. Retry that response once within the budget.
        if (sharing.html.trim().toLowerCase() !== '<!doctype html>') break
        if (!sharingUrl.searchParams.has('hl')) sharingUrl.searchParams.set('hl', 'en')
      } catch { break /* Rate limits and network failures use the ordinary page. */ }
    }
  }
  try {
    result ??= await fetchPreview(initialUrl, deadline, MAX_REDIRECTS)
  } catch (error) {
    const site = restrictedSite(initialUrl)
    const restricted = error instanceof Error && /Preview returned HTTP (?:401|403|429|451)|Too many redirects/.test(error.message)
    if (restricted) {
      // Раньше карточку получали только три захардкоженных магазина. Любой
      // другой сайт с антиботом просто ронял превью в ошибку; показываем хотя
      // бы домен — это честнее пустого места и не раскрывает содержимое.
      return { title: site ?? initialUrl.hostname, unavailable: 'restricted' }
    }
    if (google && error instanceof Error && /Preview returned HTTP (?:403|429)/.test(error.message)) {
      return { title: `${google.query} — Google ${google.images ? 'Images' : 'Search'}`, site: initialUrl.hostname, unavailable: 'restricted' }
    }
    throw error
  }
  const { finalUrl } = result
  if (result.kind === 'image' || result.kind === 'video') {
    return result.kind === 'image'
      ? { image: finalUrl.toString() }
      : { video: finalUrl.toString(), videoType: result.contentType }
  }

  const { html } = result
  const structured = structuredPreview(html)
  const inline = contentMedia(html)
  let title = metaContent(html, 'og:title') ?? metaContent(html, 'twitter:title') ?? structured.title ?? metadataText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1])
  const genericGoogleSearch = google && (!title || /^🔎|^(?:Google(?: Search)?|Search)$/i.test(title))
  if (genericGoogleSearch) title = `${google.query} — Google ${google.images ? 'Images' : 'Search'}`
  const description = metaContent(html, 'og:description') ?? metaContent(html, 'twitter:description') ?? metaContent(html, 'description') ?? structured.description
  const site = metaContent(html, 'og:site_name') ?? (google ? initialUrl.hostname : undefined)
  const declaredImage = html.match(/<link\b[^>]*\brel\s*=\s*["']image_src["'][^>]*>/i)?.[0]
  let image = await firstPublicImage([metaContent(html, 'og:image:secure_url'), metaContent(html, 'og:image:url'), metaContent(html, 'og:image'), metaContent(html, 'twitter:image'), metaContent(html, 'twitter:image:src'), metaContent(html, 'image'), structured.image, metaContent(html, 'thumbnailurl'), metaContent(html, 'thumbnail'), declaredImage ? metadataText(htmlAttribute(declaredImage, 'href')) : undefined, inline.image, ...(google ? googleResultImages(html, finalUrl) : [])], finalUrl, deadline, !!google)
  if (google && !image && Date.now() < deadline) {
    try {
      const resultsUrl = new URL('/search', initialUrl)
      resultsUrl.searchParams.set('q', google.query)
      resultsUrl.searchParams.set('udm', '2')
      const language = initialUrl.searchParams.get('hl')
      if (language) resultsUrl.searchParams.set('hl', language)
      const results = await fetchPreview(resultsUrl, deadline, MAX_REDIRECTS)
      if (results.kind === 'html') image = await firstPublicImage([metaContent(results.html, 'og:image'), ...googleResultImages(results.html, results.finalUrl)], results.finalUrl, deadline, true)
    } catch { /* Keep the text card if Google withholds result images. */ }
  }
  const videoValue = metaContent(html, 'og:video:secure_url') ?? metaContent(html, 'og:video:url') ?? metaContent(html, 'og:video') ?? metaContent(html, 'twitter:player:stream') ?? structured.video
  const videoType = metaContent(html, 'og:video:type') ?? metaContent(html, 'twitter:player:stream:content_type') ?? structured.videoType
  // og:video бывает HTML-плеером (например, YouTube). Встраиваем только видеофайлы.
  const playableVideo = videoType ? VIDEO_TYPES.has(videoType.toLowerCase()) : /\.(?:mp4|webm|ogv)(?:[?#]|$)/i.test(videoValue ?? '')
  const video = playableVideo ? await publicMediaUrl(videoValue, finalUrl, deadline) : undefined

  return {
    title: title ? title.slice(0, 300) : undefined,
    description: description ? description.slice(0, 1000) : undefined,
    image,
    ...(image && !video && metaContent(html, 'twitter:card')?.toLowerCase() === 'summary' ? { imageLayout: 'thumbnail' as const } : {}),
    video,
    videoType: video ? videoType?.toLowerCase() : undefined,
    site: site ? site.slice(0, 100) : undefined,
    ...(google && !image && !video ? { unavailable: 'no_image' as const } : {})
  }
}
