import { describe, expect, it } from 'vitest'
import { isPrivateAddress } from './linkPreview'

describe('link-preview SSRF address filter', () => {
  it.each([
    '::127.0.0.1',
    '::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1'
  ])('blocks an IPv6 form that resolves to loopback: %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true)
  })

  it('does not treat an IPv4-compatible public address as private', () => {
    expect(isPrivateAddress('::8.8.8.8')).toBe(false)
  })
})
