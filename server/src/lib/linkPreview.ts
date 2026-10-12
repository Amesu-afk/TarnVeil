import { lookup } from 'node:dns/promises'
import { request as httpRequest, type RequestOptions as HttpRequestOptions } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import { isIP } from 'node:net'

const MAX_HTML_BYTES = 512 * 1024
const REQUEST_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3
const IMAGE_TYPES = new Set(['image/avif', 'image/bmp', 'image/gif', 'image/jpeg', 'image/png', 'image/webp'])
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg'])

export type LinkPreviewData = {
  title?: string
  description?: string
  image?: string
  video?: string
  videoType?: string
  site?: string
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

  const addresses = await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DNS lookup timed out')), remaining)
    lookup(hostname, { all: true, verbatim: true }).then(
      (result) => {
        clearTimeout(timer)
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

type FetchResult = { finalUrl: URL } & (
  | { kind: 'html'; html: string }
  | { kind: 'image' | 'video'; contentType: string }
)
type ResponseResult = { html?: string; redirect?: URL; media?: 'image' | 'video'; contentType?: string }

async function fetchPreview(target: URL, deadline: number, redirectsLeft: number): Promise<FetchResult> {
  const resolved = await resolvePublicAddress(target, deadline)
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Preview request timed out')

  const options: HttpRequestOptions & HttpsRequestOptions = {
    hostname: resolved.address,
    port: target.port || undefined,
    path: `${target.pathname}${target.search}`,
    method: 'GET',
    servername: isIP(target.hostname.replace(/^\[|\]$/g, '')) ? undefined : target.hostname,
    headers: {
      Host: target.host,
      Accept: 'text/html,application/xhtml+xml,image/*,video/mp4,video/webm',
      'User-Agent': 'Mozilla/5.0 (compatible; TarnVeilLinkBot/1.0)'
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
      if (IMAGE_TYPES.has(contentType) || VIDEO_TYPES.has(contentType)) {
        // Для медиа достаточно заголовков: не скачиваем весь файл на сервер превью.
        finish({ media: IMAGE_TYPES.has(contentType) ? 'image' : 'video', contentType })
        response.destroy()
        return
      }
      if (contentType !== 'text/html' && contentType !== 'application/xhtml+xml') {
        response.resume()
        fail(new Error('Unsupported preview content type'))
        return
      }
      const declaredSize = Number(response.headers['content-length'] ?? 0)
      if (Number.isFinite(declaredSize) && declaredSize > MAX_HTML_BYTES) {
        response.resume()
        fail(new Error('Preview response is too large'))
        return
      }

      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_HTML_BYTES) {
          response.destroy(new Error('Preview response is too large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish({ html: Buffer.concat(chunks).toString('utf8') }))
      response.on('error', fail)
    })
    const timer = setTimeout(() => req.destroy(new Error('Preview request timed out')), remaining)
    req.on('error', fail)
    req.end()
  })

  if (result.redirect) {
    if (redirectsLeft <= 0) throw new Error('Too many redirects')
    return fetchPreview(result.redirect, deadline, redirectsLeft - 1)
  }
  if (result.media && result.contentType) return { kind: result.media, contentType: result.contentType, finalUrl: target }
  if (result.html === undefined) throw new Error('Empty preview response')
  return { kind: 'html', html: result.html, finalUrl: target }
}

function decodeHtml(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
}

function metaContent(html: string, name: string): string | undefined {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = tag.match(/\b(?:property|name)\s*=\s*(["'])(.*?)\1/i)?.[2]
    if (key?.toLowerCase() !== name) continue
    const value = tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i)?.[2]
    if (value?.trim()) return decodeHtml(value.trim())
  }
  return undefined
}

async function publicMediaUrl(value: string | undefined, base: URL, deadline: number): Promise<string | undefined> {
  if (!value) return undefined
  try {
    const target = parseWebUrl(new URL(value, base).toString())
    if (target.toString().length > 2048) return undefined
    await resolvePublicAddress(target, deadline)
    return target.toString()
  } catch {
    return undefined
  }
}

export async function fetchLinkPreview(input: string): Promise<LinkPreviewData> {
  const initialUrl = parseWebUrl(input)
  const deadline = Date.now() + REQUEST_TIMEOUT_MS
  const result = await fetchPreview(initialUrl, deadline, MAX_REDIRECTS)
  const { finalUrl } = result
  if (result.kind !== 'html') {
    return result.kind === 'image'
      ? { image: finalUrl.toString() }
      : { video: finalUrl.toString(), videoType: result.contentType }
  }

  const { html } = result
  const title = metaContent(html, 'og:title') ?? metaContent(html, 'twitter:title') ?? decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '')
  const description = metaContent(html, 'og:description') ?? metaContent(html, 'twitter:description') ?? metaContent(html, 'description')
  const site = metaContent(html, 'og:site_name')
  const image = await publicMediaUrl(metaContent(html, 'og:image:secure_url') ?? metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image') ?? metaContent(html, 'twitter:image:src'), finalUrl, deadline)
  const videoValue = metaContent(html, 'og:video:secure_url') ?? metaContent(html, 'og:video:url') ?? metaContent(html, 'og:video') ?? metaContent(html, 'twitter:player:stream')
  const videoType = metaContent(html, 'og:video:type') ?? metaContent(html, 'twitter:player:stream:content_type')
  // og:video бывает HTML-плеером (например, YouTube). Встраиваем только видеофайлы.
  const playableVideo = videoType ? VIDEO_TYPES.has(videoType.toLowerCase()) : /\.(?:mp4|webm|ogv)(?:[?#]|$)/i.test(videoValue ?? '')
  const video = playableVideo ? await publicMediaUrl(videoValue, finalUrl, deadline) : undefined

  return {
    title: title ? title.slice(0, 300) : undefined,
    description: description ? description.slice(0, 1000) : undefined,
    image,
    video,
    videoType: video ? videoType?.toLowerCase() : undefined,
    site: site ? site.slice(0, 100) : undefined
  }
}
