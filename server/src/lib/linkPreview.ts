import { lookup } from 'node:dns/promises'
import { request as httpRequest, type RequestOptions as HttpRequestOptions } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import { isIP } from 'node:net'

const MAX_HTML_BYTES = 512 * 1024
const REQUEST_TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3

export type LinkPreviewData = {
  title?: string
  description?: string
  image?: string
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

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0]
  const family = isIP(normalized)
  if (family === 4) return isPrivateIpv4(normalized)
  if (family !== 6) return true
  if (normalized.startsWith('::ffff:')) return true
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

type FetchResult = { html: string; finalUrl: URL }

async function fetchHtml(target: URL, deadline: number, redirectsLeft: number): Promise<FetchResult> {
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
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': 'Mozilla/5.0 (compatible; TarnVeilLinkBot/1.0)'
    }
  }
  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest

  const result = await new Promise<{ html?: string; redirect?: URL }>((resolve, reject) => {
    let settled = false
    const finish = (value: { html?: string; redirect?: URL }) => {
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

      const contentType = String(response.headers['content-type'] ?? '').toLowerCase()
      if (!contentType.startsWith('text/html') && !contentType.startsWith('application/xhtml+xml')) {
        response.resume()
        fail(new Error('Preview response is not HTML'))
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
    return fetchHtml(result.redirect, deadline, redirectsLeft - 1)
  }
  if (result.html === undefined) throw new Error('Empty preview response')
  return { html: result.html, finalUrl: target }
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
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(`<meta[^>]*?(?:property|name)=["']${escaped}["'][^>]*?content=["'](.*?)["']`, 'i'),
    new RegExp(`<meta[^>]*?content=["'](.*?)["'][^>]*?(?:property|name)=["']${escaped}["']`, 'i')
  ]
  for (const pattern of patterns) {
    const match = html.match(pattern)
    if (match) return decodeHtml(match[1].trim())
  }
  return undefined
}

export async function fetchLinkPreview(input: string): Promise<LinkPreviewData> {
  const initialUrl = parseWebUrl(input)
  const deadline = Date.now() + REQUEST_TIMEOUT_MS
  const { html, finalUrl } = await fetchHtml(initialUrl, deadline, MAX_REDIRECTS)
  const title = metaContent(html, 'og:title') ?? decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '')
  const description = metaContent(html, 'og:description') ?? metaContent(html, 'description')
  const site = metaContent(html, 'og:site_name')
  const imageValue = metaContent(html, 'og:image')
  let image: string | undefined

  if (imageValue) {
    try {
      const imageUrl = parseWebUrl(new URL(imageValue, finalUrl).toString())
      await resolvePublicAddress(imageUrl, deadline)
      image = imageUrl.toString().slice(0, 2048)
    } catch {
      image = undefined
    }
  }

  return {
    title: title ? title.slice(0, 300) : undefined,
    description: description ? description.slice(0, 1000) : undefined,
    image,
    site: site ? site.slice(0, 100) : undefined
  }
}
