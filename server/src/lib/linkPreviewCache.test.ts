import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { LinkPreviewCache } from './linkPreviewCache'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    if (resolve(dirname(folder)) !== resolve(tmpdir()) || !folder.includes('tarnveil-preview-cache-')) throw new Error('Unexpected test cache path')
    await rm(folder, { recursive: true, force: true })
  }
})

describe('last successful link preview cache', () => {
  it('restores the declared summary thumbnail layout after restart', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tarnveil-preview-cache-')); folders.push(folder)
    const file = join(folder, 'cards.json')
    const data = { title: 'Topic', image: 'https://cdn.example.com/topic.png', imageLayout: 'thumbnail' as const }
    await new LinkPreviewCache(file).put('topic', data)
    const restarted = new LinkPreviewCache(file)
    await restarted.ready()
    expect(restarted.fresh('topic')).toEqual(data)
  })

  it('preserves and restores a Reddit player even without a thumbnail', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tarnveil-preview-cache-')); folders.push(folder)
    const file = join(folder, 'cards.json')
    let now = 1_000_000
    const cache = new LinkPreviewCache(file, () => now)
    const data = { title: 'Video', embed: 'https://www.redditmedia.com/mediaembed/abc' }
    await cache.put('post', data)
    now += 11 * 60_000
    const restarted = new LinkPreviewCache(file, () => now)
    await restarted.ready()
    expect(await restarted.put('post', {})).toEqual(data)
  })

  it('preserves a media card after partial responses and expires it after one day', async () => {
    let now = 1_000_000
    const cache = new LinkPreviewCache(undefined, () => now)
    const rich = { title: 'Dune', image: 'https://cdn.example.com/dune.jpg' }
    await cache.put('dune', rich)
    now += 10 * 60_000 + 1
    expect(cache.fresh('dune')).toBeUndefined()
    expect(await cache.put('dune', { title: 'Google Search', unavailable: 'no_image' })).toEqual(rich)
    expect(cache.fresh('dune')).toEqual(rich)
    now += 24 * 60 * 60_000
    expect(cache.stale('dune')).toBeUndefined()
    expect(await cache.put('dune', { title: 'Google Search' })).toEqual({ title: 'Google Search' })
  })

  it('restores genuine media metadata after a server restart and never persists empty/restricted cards', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tarnveil-preview-cache-')); folders.push(folder)
    const file = join(folder, 'cards.json')
    let now = 1_000_000
    const first = new LinkPreviewCache(file, () => now)
    await first.ready()
    await first.put('blocked', { title: 'DNS', unavailable: 'restricted' })
    await first.put('rich', { title: 'Dune', image: 'https://cdn.example.com/dune.jpg', description: undefined })
    // Новый формат — JSONL: по строке на карточку, без переписывания всего файла.
    const lines = (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean)
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])[0]).toBe('rich')
    now += 11 * 60_000
    const restarted = new LinkPreviewCache(file, () => now)
    await restarted.ready()
    expect(restarted.fresh('rich')).toBeUndefined()
    expect(restarted.stale('rich')?.image).toBe('https://cdn.example.com/dune.jpg')
    expect(restarted.stale('blocked')).toBeUndefined()
  })

  it('keeps a failed fetch as a short negative card', async () => {
    let now = 1_000_000
    const cache = new LinkPreviewCache(undefined, () => now)
    expect(await cache.put('down', {})).toEqual({})
    expect(cache.fresh('down')).toEqual({})
    now += 5 * 60_000 + 1
    expect(cache.fresh('down')).toBeUndefined()
  })

  it('ignores corrupt files and oversized or expired saved fields', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tarnveil-preview-cache-')); folders.push(folder)
    const file = join(folder, 'cards.json')
    await writeFile(file, 'invalid json')
    await expect(new LinkPreviewCache(file).ready()).resolves.toBeUndefined()
    await writeFile(file, JSON.stringify([
      ['large', { freshUntil: 2000, staleUntil: 2000, data: { image: 'x'.repeat(2049) } }],
      ['expired', { freshUntil: 500, staleUntil: 500, data: { image: 'https://example.com/a.jpg' } }]
    ]))
    const cache = new LinkPreviewCache(file, () => 1000)
    await cache.ready()
    expect(cache.fresh('large')).toBeUndefined()
    expect(cache.stale('expired')).toBeUndefined()
  })
})
