import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchLinkPreview, isPrivateAddress, linkPreviewCacheKey, resetLinkPreviewCaches } from './linkPreview'

const { lookupMock, requestMock } = vi.hoisted(() => ({ lookupMock: vi.fn(), requestMock: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: lookupMock }))
vi.mock('node:http', () => ({ request: requestMock }))
vi.mock('node:https', () => ({ request: requestMock }))

type StubResponse = { status?: number; contentType?: string; body?: string | Buffer; location?: string; size?: number }
let responses: StubResponse[]
let streams: PassThrough[]
let requestBodies: (string | undefined)[]

beforeEach(() => {
  resetLinkPreviewCaches()
  responses = []
  streams = []
  requestBodies = []
  lookupMock.mockReset().mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
  requestMock.mockReset().mockImplementation((_options, onResponse) => {
    const request = Object.assign(new EventEmitter(), {
      end: (body?: string) => {
        // Проверка размера медиа — отдельный HEAD, у него нет фикстуры тела.
        // Отвечаем как типичный CDN: небольшая картинка правильного типа.
        if (_options?.method === 'HEAD') {
          queueMicrotask(() => {
            const response = Object.assign(new PassThrough(), {
              statusCode: 200,
              headers: { 'content-type': 'image/png', 'content-length': '1024' }
            })
            onResponse(response)
            response.end()
          })
          return
        }
        requestBodies.push(body)
        queueMicrotask(() => {
          const stub = responses.shift()
          if (!stub) { request.emit('error', new Error('Missing response fixture')); return }
          const response = Object.assign(new PassThrough(), {
            statusCode: stub.status ?? 200,
            headers: { 'content-type': stub.contentType ?? 'text/html', location: stub.location, 'content-length': stub.size }
          })
          streams.push(response)
          onResponse(response)
          if (!response.destroyed) response.end(stub.body ?? '')
        })
      },
      destroy: (error: Error) => { request.emit('error', error) }
    })
    return request
  })
})
afterEach(() => { vi.restoreAllMocks() })

describe('link-preview SSRF address filter', () => {
  it.each([
    '::127.0.0.1',
    '::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1',
    // 6to4 wraps the IPv4 literal in the next two hextets.
    '2002:7f00:1::',
    // Teredo stores the client IPv4 XORed with 0xffff.
    '2001:0:4136:e378:8000:63bf:80ff:fffe',
    // RFC 6666 discard-only prefix is never a real destination.
    '100::1'
  ])('blocks an IPv6 form that resolves to loopback: %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true)
  })

  it('does not treat an IPv4-compatible public address as private', () => {
    expect(isPrivateAddress('::8.8.8.8')).toBe(false)
  })
})

describe('fetchLinkPreview', () => {
  it('extracts a lead poster from real page content without starting an arbitrary trailer', async () => {
    responses.push({ body: '<title>Home - Betacraft</title><nav><img src="/logo.png"></nav><main><video src="/assets/img/trailer.mp4" poster="/assets/img/trailer.webp" controls>Trailer</video></main>' })
    const preview = await fetchLinkPreview('https://betacraft.uk/')
    expect(preview).toMatchObject({ title: 'Home - Betacraft', image: 'https://betacraft.uk/assets/img/trailer.webp' })
    expect(preview.video).toBeUndefined()
  })

  it('uses large content images while skipping navigation, avatars and icons', async () => {
    responses.push({ body: '<title>Article</title><nav><img width="400" height="300" src="/logo.png"></nav><article><img width="300" height="200" class="avatar" src="/avatar.jpg"><img width="40" height="40" src="/icon.png"><img width="300" height="202" src="/animals.png"></article>' })
    expect(await fetchLinkPreview('https://example.com/')).toMatchObject({ image: 'https://example.com/animals.png' })
  })

  it('keeps private content media out of the fallback', async () => {
    responses.push({ body: '<title>Article</title><main><video src="http://127.0.0.1/video.mp4" poster="http://127.0.0.1/poster.png"></video></main>' })
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    expect(await fetchLinkPreview('https://example.com/')).toMatchObject({ title: 'Article', image: undefined, video: undefined })
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('uses official Reddit oEmbed metadata without executing its embed HTML', async () => {
    responses.push({ contentType: 'application/json', body: JSON.stringify({ title: 'I restored the 2013 Minecraft website!', thumbnail_url: 'https://preview.redd.it/minecraft.jpg', html: '<script>unsafe()</script>' }) }, { body: '' })
    const url = 'https://www.reddit.com/r/SilverAgeMinecraft/comments/18w0pfm/i_restored_the_2013_minecraft_website_different/?utm_source=share'
    expect(await fetchLinkPreview(url)).toMatchObject({ title: 'I restored the 2013 Minecraft website!', site: 'Reddit · r/SilverAgeMinecraft', image: 'https://preview.redd.it/minecraft.jpg' })
    expect(requestMock.mock.calls[0][0].path).toBe('/oembed?url=https%3A%2F%2Fwww.reddit.com%2Fr%2FSilverAgeMinecraft%2Fcomments%2F18w0pfm%2Fi_restored_the_2013_minecraft_website_different%2F')
    expect(requestMock.mock.calls.filter(([options]) => options.method !== 'HEAD')).toHaveLength(2)
    expect(requestMock.mock.calls[1][0].servername).toBe('embed.reddit.com')
  })

  it('falls back safely when Reddit oEmbed is invalid or points its thumbnail at a private host', async () => {
    // oEmbed, blocked embed page, blocked archive, then the ordinary page.
    responses.push({ contentType: 'application/json', body: 'invalid json' }, { status: 403 }, { status: 403 }, { body: '<title>Actual post</title><meta property="og:image" content="/post.jpg">' })
    expect(await fetchLinkPreview('https://www.reddit.com/r/test/comments/abc/post/')).toMatchObject({ title: 'Actual post', image: 'https://www.reddit.com/post.jpg' })
    responses.push({ contentType: 'application/json', body: JSON.stringify({ title: 'Post', thumbnail_url: 'http://127.0.0.1/internal.png' }) }, { body: '' })
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    expect(await fetchLinkPreview('https://www.reddit.com/r/test/comments/def/post/')).toMatchObject({ title: 'Post', image: undefined })
  })

  it('keeps the official Reddit player but drops its blocked external-preview poster', async () => {
    responses.push(
      { contentType: 'application/json', body: JSON.stringify({ title: 'How the 10x Vibe Coding Speedup is Going', html: '<iframe src="https://unsafe.example/embed"></iframe>' }) },
      { body: '<shreddit-player src="https://v.redd.it/clip/HLSPlaylist.m3u8" poster="https://external-preview.redd.it/post.png?width=640&amp;format=pjpg" preview="https://v.redd.it/clip/CMAF_96.mp4"><script>ignored()</script></shreddit-player>' }
    )
    expect(await fetchLinkPreview('https://www.reddit.com/r/vibecoding/comments/1wwpfd9/how_the_10x_vibe_coding_speedup_is_going/')).toEqual({
      title: 'How the 10x Vibe Coding Speedup is Going', site: 'Reddit · r/vibecoding',
      image: undefined,
      video: 'https://v.redd.it/clip/CMAF_96.mp4',
      videoType: 'video/mp4',
      embed: 'https://www.redditmedia.com/mediaembed/1wwpfd9'
    })
    expect(requestMock.mock.calls[1][0].path).toBe('/r/vibecoding/comments/1wwpfd9/how_the_10x_vibe_coding_speedup_is_going/?embed=true')
  })

  it('retains Reddit media when oEmbed fails and rejects a private embed-page redirect', async () => {
    responses.push({ status: 403 }, { body: '<h2>Video post</h2><shreddit-player poster="/poster.png"></shreddit-player>' })
    expect(await fetchLinkPreview('https://old.reddit.com/r/test/comments/abc/post/')).toMatchObject({ title: 'Video post', embed: 'https://www.redditmedia.com/mediaembed/abc' })
    responses.push({ contentType: 'application/json', body: '{"title":"Post"}' }, { status: 302, location: 'http://127.0.0.1/internal' })
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    expect(await fetchLinkPreview('https://www.reddit.com/r/test/comments/def/post/')).toMatchObject({ title: 'Post', embed: undefined })
    expect(requestMock.mock.calls.some(([options]) => options.hostname === '127.0.0.1')).toBe(false)
  })

  it('shows the real provider restriction without inventing merchant content', async () => {
    responses.push({ status: 401 })
    expect(await fetchLinkPreview('https://www.dns-shop.ru/product/id/name/')).toEqual({ title: 'DNS', unavailable: 'restricted' })
    responses.push({ status: 403 })
    expect(await fetchLinkPreview('https://www.ozon.ru/product/item-1/')).toEqual({ title: 'Ozon', unavailable: 'restricted' })
    responses.push({ status: 403 }, { status: 403 })
    expect(await fetchLinkPreview('https://www.nexusmods.com/valheim/mods/3614')).toEqual({ title: 'Nexus Mods', unavailable: 'restricted' })
    responses.push({ status: 401 })
    // Раньше карточку получали только три известных магазина; теперь любой
    // антибот-ответ даёт хотя бы домен вместо ошибки.
    expect(await fetchLinkPreview('https://www.dns-shop.ru.example.com/product/id/name/')).toEqual({
      title: 'www.dns-shop.ru.example.com',
      unavailable: 'restricted'
    })
  })

  it('reads a public Nexus mod from the official catalogue without authentication or game-specific constants', async () => {
    responses.push(
      { contentType: 'application/json', body: JSON.stringify({ data: { game: { id: 42, domainName: 'anothergame', name: 'Another Game' } } }) },
      { contentType: 'application/json', body: JSON.stringify({ data: { mod: { modId: 123, name: 'Railway', summary: 'Build stations', pictureUrl: 'https://staticdelivery.nexusmods.com/mods/42/images/poster.png', game: { domainName: 'anothergame' } } } }) }
    )
    expect(await fetchLinkPreview('https://www.nexusmods.com/anothergame/mods/123?tab=files')).toEqual({ title: 'Railway', description: 'Build stations', image: 'https://staticdelivery.nexusmods.com/mods/42/images/poster.png', site: 'Nexus Mods :: Another Game' })
    expect(requestMock.mock.calls.filter(([options]) => options.method !== 'HEAD').map(([options]) => ({ method: options.method, servername: options.servername, path: options.path }))).toEqual([
      { method: 'POST', servername: 'api.nexusmods.com', path: '/v2/graphql' },
      { method: 'POST', servername: 'api.nexusmods.com', path: '/v2/graphql' }
    ])
    expect(JSON.parse(requestBodies[0]!).variables).toEqual({ domain: 'anothergame' })
    expect(JSON.parse(requestBodies[1]!).variables).toEqual({ game: '42', mod: '123' })
    expect(requestMock.mock.calls[0][0].headers).not.toHaveProperty('Authorization')
    expect(requestMock.mock.calls[0][0].headers).not.toHaveProperty('Cookie')
  })

  it.each([
    { modId: 99, game: { domainName: 'valheim' } },
    { modId: 3614, game: { domainName: 'anothergame' } },
  ])('rejects mismatched Nexus catalogue results: %j', async identity => {
    responses.push(
      { contentType: 'application/json', body: JSON.stringify({ data: { game: { id: 3667, domainName: 'valheim' } } }) },
      { contentType: 'application/json', body: JSON.stringify({ data: { mod: { ...identity, name: 'Wrong mod', pictureUrl: 'https://cdn.example.com/wrong.png' } } }) },
      { status: 403 }
    )
    expect(await fetchLinkPreview('https://www.nexusmods.com/valheim/mods/3614')).toEqual({ title: 'Nexus Mods', unavailable: 'restricted' })
  })

  it('rejects a private Nexus image and never forwards API POST bodies through redirects', async () => {
    responses.push(
      { contentType: 'application/json', body: JSON.stringify({ data: { game: { id: 3667, domainName: 'valheim' } } }) },
      { contentType: 'application/json', body: JSON.stringify({ data: { mod: { modId: 3614, name: 'Real mod', pictureUrl: 'http://127.0.0.1/private', game: { domainName: 'valheim' } } } }) },
      { status: 302, location: 'https://evil.example/query' },
      { body: '<title>Ordinary page fallback</title>' }
    )
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    expect(await fetchLinkPreview('https://www.nexusmods.com/valheim/mods/3614')).toMatchObject({ title: 'Real mod', image: undefined })
    expect(await fetchLinkPreview('https://www.nexusmods.com/valheim/mods/3615')).toMatchObject({ title: 'Ordinary page fallback' })
    expect(requestMock.mock.calls.some(([options]) => options.servername === 'evil.example' || options.hostname === '127.0.0.1')).toBe(false)
  })

  it('does not send Nexus catalogue queries for lookalike hosts or unrelated paths', async () => {
    responses.push({ body: '<title>Ordinary page</title>' }, { body: '<title>Nexus news</title>' })
    await fetchLinkPreview('https://www.nexusmods.com.evil.example/valheim/mods/3614')
    await fetchLinkPreview('https://www.nexusmods.com/news/3614')
    expect(requestMock.mock.calls.every(([options]) => options.method === 'GET')).toBe(true)
  })

  it('uses a compact thumbnail only when the page declares a summary card', async () => {
    responses.push({ body: '<meta property="og:title" content="Pat &amp; Mat"><meta property="og:image" content="https://cdn.example.com/collage.png"><meta name="twitter:card" content="summary">' })
    expect(await fetchLinkPreview('https://example.com/topic')).toMatchObject({ title: 'Pat & Mat', imageLayout: 'thumbnail' })
    responses.push({ body: '<meta property="og:image" content="https://cdn.example.com/poster.png"><meta name="twitter:card" content="summary_large_image">' })
    expect((await fetchLinkPreview('https://example.com/article')).imageLayout).toBeUndefined()
  })

  it('shares the cache for the same Google query while preserving language and search mode', () => {
    const canonical = linkPreviewCacheKey('https://www.google.com/search?q=Pat+%26+Mat')
    expect(linkPreviewCacheKey('https://www.google.com/search?q=Pat+%26+Mat&oq=Pat+%26+Mat&gs_lcrp=chrome')).toBe(canonical)
    expect(linkPreviewCacheKey('https://www.google.com/search?q=Pat+%26+Mat&hl=en')).not.toBe(canonical)
    expect(linkPreviewCacheKey('https://www.google.com/search?q=Pat+%26+Mat&udm=2')).not.toBe(canonical)
    expect(linkPreviewCacheKey('https://example.com/article?token=one')).not.toBe(linkPreviewCacheKey('https://example.com/article?token=two'))
    // Якорь не уходит на сервер и не меняет карточку — ключ должен совпадать.
    expect(linkPreviewCacheKey('https://example.com/article#intro')).toBe(linkPreviewCacheKey('https://example.com/article#comments'))
  })
  it('fetches Google search sharing metadata and decodes Cyrillic and hexadecimal entities', async () => {
    responses.push({ body: '<meta property="og:site_name" content="www.google.com"><meta property="og:title" content="&#1055;&#1072;&#1090; &#x438; &#1052;&#1072;&#1090;"><meta property="og:description" content="Два соседа &amp; их приключения"><meta property="og:image" content="https://dimg-pa.googleapis.com/ic/collage.png?sig=public&amp;lc=false">' })
    const preview = await fetchLinkPreview('https://www.google.com/search?q=Pat+%26+Mat&oq=Pat+%26+Mat&sourceid=chrome')
    expect(preview).toMatchObject({ title: 'Пат и Мат', description: 'Два соседа & их приключения', site: 'www.google.com', image: 'https://dimg-pa.googleapis.com/ic/collage.png?sig=public&lc=false' })
    expect(requestMock.mock.calls[0][0].path).toBe('/knowledgegraphshares?q=Pat+%26+Mat')
  })

  it('retrieves a Google Images collage without Chrome tracking and viewport parameters', async () => {
    responses.push({ body: '<meta property="og:title" content="&#128270; dune spice harvester&#160;&#8211; Google Search"><meta property="og:image" content="https://dimg-pa.googleapis.com/ic/harvester.png">' })
    const preview = await fetchLinkPreview('https://www.google.com/search?q=dune+spice+harvester&udm=2&biw=1717&bih=964&sclient=gws-wiz-img')
    expect(preview).toMatchObject({ image: 'https://dimg-pa.googleapis.com/ic/harvester.png', site: 'www.google.com' })
    expect(preview.title).toContain('dune spice harvester')
    expect(preview.title).not.toContain('&#')
    expect(requestMock.mock.calls[0][0].path).toBe('/knowledgegraphshares?q=dune+spice+harvester')
  })

  it('uses the actual search query when Google cannot provide a sharing card', async () => {
    responses.push({ status: 429 }, { body: '<title>Google Search</title>' }, { body: '' })
    const preview = await fetchLinkPreview('https://www.google.com/search?q=dune+spice+harvester&udm=2')
    expect(preview.title).toBe('dune spice harvester — Google Images')
    expect(preview.image).toBeUndefined()
    expect(preview.unavailable).toBe('no_image')
    expect(requestMock).toHaveBeenCalledTimes(3)
  })

  it('retries a transient empty sharing response once with HTML headers', async () => {
    responses.push({ body: '<!doctype html>' }, { body: '<meta property="og:title" content="Pat &amp; Mat"><meta property="og:image" content="https://dimg-pa.googleapis.com/ic/pat.png">' })
    expect(await fetchLinkPreview('https://www.google.com/search?q=Pat+%26+Mat')).toMatchObject({ title: 'Pat & Mat', image: 'https://dimg-pa.googleapis.com/ic/pat.png' })
    expect(requestMock.mock.calls.filter(([options]) => options.method !== 'HEAD')).toHaveLength(2)
    expect(requestMock.mock.calls[0][0].headers.Accept).toBe('text/html')
  })

  it('does not present a generic Google logo as search-result content', async () => {
    responses.push({ body: '<meta property="og:title" content="&#128270; dune spice harvester – Google Search"><meta property="og:image" content="https://www.google.com/images/branding/googleg_gradient/1x/googleg_gradient_standard_192dp.png">' }, { status: 429 })
    expect(await fetchLinkPreview('https://www.google.com/search?q=dune+spice+harvester&udm=2')).toMatchObject({ title: 'dune spice harvester — Google Images', image: undefined })
  })

  it('fills a logo-only regional search card from its real English sharing card', async () => {
    responses.push({ body: '<meta property="og:title" content="&#128270; dune spice harvester – Google Search"><meta property="og:image" content="https://www.google.com/images/branding/googleg.png">' }, { body: '<meta property="og:title" content="&#128270; dune spice harvester – Google Search"><meta property="og:image" content="https://dimg-pa.googleapis.com/ic/harvester.png">' })
    expect(await fetchLinkPreview('https://www.google.com/search?q=dune+spice+harvester&udm=2')).toMatchObject({ title: 'dune spice harvester — Google Images', image: 'https://dimg-pa.googleapis.com/ic/harvester.png' })
    expect(requestMock.mock.calls[1][0].path).toBe('/knowledgegraphshares?q=dune+spice+harvester&hl=en')
  })

  it('fills a missing Google sharing image from an actual result thumbnail', async () => {
    responses.push(
      { body: '<!doctype html>' }, { body: '<!doctype html>' },
      { body: '<title>Google Search</title>' },
      { body: '<img src="https://www.google.com/images/branding/logo.png"><img data-src="https://encrypted-tbn0.gstatic.com/images?q=pat&amp;s=10">' }
    )
    const preview = await fetchLinkPreview('https://www.google.com/search?q=Pat+%26+Mat&sourceid=chrome')
    expect(preview).toMatchObject({ title: 'Pat & Mat — Google Search', image: 'https://encrypted-tbn0.gstatic.com/images?q=pat&s=10' })
    expect(preview.unavailable).toBeUndefined()
    expect(requestMock.mock.calls[3][0].path).toBe('/search?q=Pat+%26+Mat&udm=2')
  })

  it('skips an unusable OpenGraph image and uses a valid Twitter fallback', async () => {
    responses.push({ body: '<title>Article</title><meta property="og:image:secure_url" content="data:image/png;base64,invalid"><meta property="og:image" content="http://127.0.0.1/private"><meta name="twitter:image" content="https://cdn.example.com/cover.jpg">' })
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    expect(await fetchLinkPreview('https://example.com/article')).toMatchObject({ image: 'https://cdn.example.com/cover.jpg' })
  })

  it('plays a declared JSON-LD video file while ignoring HTML embed URLs', async () => {
    responses.push({ body: '<script type="application/ld+json">{"@type":"VideoObject","name":"Clip","contentUrl":"/clip.mp4","encodingFormat":"video/mp4","thumbnailUrl":"/poster.jpg","embedUrl":"https://untrusted.example/player"}</script>' })
    const preview = await fetchLinkPreview('https://example.com/watch')
    expect(preview).toMatchObject({ title: 'Clip', image: 'https://example.com/poster.jpg', video: 'https://example.com/clip.mp4', videoType: 'video/mp4' })
    expect(preview.embed).toBeUndefined()
  })

  it('does not use a Google provider for a lookalike hostname', async () => {
    responses.push({ body: '<title>Regular article</title>' })
    expect(await fetchLinkPreview('https://www.google.com.example.com/search?q=Pat')).toMatchObject({ title: 'Regular article' })
    expect(requestMock.mock.calls[0][0].path).toBe('/search?q=Pat')
    expect(requestMock.mock.calls[0][0].headers['User-Agent']).toContain('TarnVeilLinkBot')
  })

  it('respects the declared HTML encoding before decoding metadata', async () => {
    responses.push({ contentType: 'text/html; charset=iso-8859-1', body: Buffer.from('<meta property="og:title" content="caf\xe9\xa0&amp; th\xe9">', 'latin1') })
    expect(await fetchLinkPreview('https://example.com/article')).toMatchObject({ title: 'café & thé' })
  })

  it('supports unquoted metadata attributes and single-pass entity decoding', async () => {
    responses.push({ body: '<meta property=og:title content="A &amp;lt; B &#x1f603;"><meta content="An article" name=description>' })
    expect(await fetchLinkPreview('https://example.com/article')).toMatchObject({ title: 'A &lt; B 😃', description: 'An article' })
  })

  it('uses article JSON-LD and its referenced image when OpenGraph is missing', async () => {
    responses.push({ body: `<title>Generic site title</title><script type="application/ld+json">${JSON.stringify({ '@graph': [
      { '@type': 'Organization', name: 'Publisher', logo: 'https://cdn.example.com/logo.png' },
      { '@type': 'ImageObject', '@id': '#hero', url: '/hero.jpg' },
      { '@type': 'NewsArticle', headline: 'Actual article', description: 'Article summary', image: { '@id': '#hero' } }
    ] })}</script>` })
    expect(await fetchLinkPreview('https://example.com/news/1')).toMatchObject({ title: 'Actual article', description: 'Article summary', image: 'https://example.com/hero.jpg' })
  })

  it('preserves OpenGraph fields while filling missing media from JSON-LD', async () => {
    responses.push({ body: '<meta property="og:title" content="Preferred title"><script type="application/ld+json">{"@type":"Product","name":"Product title","image":["https://cdn.example.com/product.jpg"]}</script>' })
    expect(await fetchLinkPreview('https://example.com/product')).toMatchObject({ title: 'Preferred title', image: 'https://cdn.example.com/product.jpg' })
  })

  it('ignores malformed JSON-LD and rejects private fallback image URLs', async () => {
    responses.push({ body: '<title>Article</title><script type="application/ld+json">not json</script><script type="application/ld+json">{"@type":"Article","headline":"Article","image":"http://127.0.0.1/private.png"}</script>' })
    lookupMock.mockImplementation(async hostname => [{ address: hostname === '127.0.0.1' ? '127.0.0.1' : '8.8.8.8', family: 4 }])
    const preview = await fetchLinkPreview('https://example.com/article')
    expect(preview.title).toBe('Article')
    expect(preview.image).toBeUndefined()
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('recognizes the Google image URL by MIME type without reading its body', async () => {
    const url = 'https://encrypted-tbn0.gstatic.com/images?q=tbn:example&s=10'
    responses.push({ contentType: 'image/jpeg; charset=binary', size: 10_000_000 })
    expect(await fetchLinkPreview(url)).toEqual({ image: url })
    expect(streams[0].destroyed).toBe(true)
    expect(streams[0].listenerCount('data')).toBe(0)
    expect(requestMock.mock.calls[0][0]).toMatchObject({ hostname: '8.8.8.8', servername: 'encrypted-tbn0.gstatic.com' })
  })

  it('recognizes a direct video without downloading it', async () => {
    responses.push({ contentType: 'video/mp4', size: 100_000_000 })
    expect(await fetchLinkPreview('https://cdn.example.com/watch?id=1')).toEqual({ video: 'https://cdn.example.com/watch?id=1', videoType: 'video/mp4' })
    expect(streams[0].destroyed).toBe(true)
  })

  it('follows public redirects and uses the final image URL', async () => {
    responses.push({ status: 302, location: 'https://cdn.example.com/image' }, { contentType: 'image/webp' })
    expect(await fetchLinkPreview('https://example.com/photo')).toEqual({ image: 'https://cdn.example.com/image' })
    expect(lookupMock).toHaveBeenCalledWith('cdn.example.com', { all: true, verbatim: true })
  })

  it('extracts Tenor Twitter image and stream metadata, including apostrophes', async () => {
    responses.push({ body: `<meta property="og:site_name" content="Tenor">
      <meta property="og:title" content="Cat's GIF">
      <meta content="Watch &amp; share" name="twitter:description">
      <meta name="twitter:image" content="https://media1.tenor.com/cat.gif">
      <meta name="twitter:player:stream" content="https://media.tenor.com/cat.mp4">
      <meta name="twitter:player:stream:content_type" content="video/mp4">` })
    expect(await fetchLinkPreview('https://tenor.com/view/cat')).toMatchObject({ site: 'Tenor', title: "Cat's GIF", description: 'Watch & share', image: 'https://media1.tenor.com/cat.gif', video: 'https://media.tenor.com/cat.mp4', videoType: 'video/mp4' })
  })

  it('preserves article previews and resolves relative OpenGraph images', async () => {
    responses.push({ body: '<meta property="og:title" content="Article"><meta property="og:image" content="/cover.jpg"><meta name="description" content="About this article">' })
    expect(await fetchLinkPreview('https://example.com/articles/1')).toMatchObject({ title: 'Article', description: 'About this article', image: 'https://example.com/cover.jpg' })
  })

  it('does not embed an HTML player as a video file', async () => {
    responses.push({ body: '<meta property="og:title" content="Video"><meta property="og:video" content="https://example.com/embed/123"><meta property="og:video:type" content="text/html">' })
    const preview = await fetchLinkPreview('https://example.com/watch')
    expect(preview.title).toBe('Video')
    expect(preview.video).toBeUndefined()
  })

  it('rejects redirects to private addresses before requesting them', async () => {
    responses.push({ status: 302, location: 'https://private.example.com/image' })
    lookupMock.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }]).mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
    await expect(fetchLinkPreview('https://example.com/redirect')).rejects.toThrow('Private or unresolved address')
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('omits private image and video metadata while keeping the title', async () => {
    responses.push({ body: '<meta property="og:title" content="Article"><meta property="og:image" content="https://private.example.com/image"><meta property="og:video" content="https://private.example.com/movie.mp4">' })
    lookupMock.mockImplementation(async (hostname) => [{ address: hostname === 'private.example.com' ? '10.0.0.1' : '8.8.8.8', family: 4 }])
    const preview = await fetchLinkPreview('https://example.com/article')
    expect(preview.title).toBe('Article')
    expect(preview.image).toBeUndefined()
    expect(preview.video).toBeUndefined()
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('reads only a bounded prefix of large pages without losing their head metadata', async () => {
    responses.push({ size: 3_000_000, body: '<title>Large page</title><meta property="og:image" content="/cover.jpg">' + ' '.repeat(2_200_000) + '<meta property="og:title" content="Past the limit">' })
    expect(await fetchLinkPreview('https://example.com/large')).toMatchObject({ title: 'Large page', image: 'https://example.com/cover.jpg' })
    expect(streams[0].destroyed).toBe(true)
  })

  it('rejects oversized JSON and unsupported downloads', async () => {
    responses.push({ contentType: 'application/json', size: 600_000 }, { body: '' }, { body: '<title>Fallback post</title>' })
    expect(await fetchLinkPreview('https://www.reddit.com/r/test/comments/abc/post/')).toMatchObject({ title: 'Fallback post' })
    responses.push({ contentType: 'application/pdf' })
    await expect(fetchLinkPreview('https://example.com/file')).rejects.toThrow('Unsupported preview content type')
  })
})
