import { describe, expect, it } from 'vitest'
import { dmForwardOptions } from './dmForward'

describe('DM forwarding privacy mode', () => {
  it('keeps secret messages in the secret thread', () => {
    expect(dmForwardOptions({ encrypted: true }, 'secret')).toEqual({ thread: 'secret', forceEncrypted: true })
  })

  it('re-encrypts legacy E2EE messages forwarded from main', () => {
    expect(dmForwardOptions({ encrypted: true }, 'main')).toEqual({ thread: 'main', forceEncrypted: true })
  })

  it('keeps ordinary cloud messages in main without forcing encryption', () => {
    expect(dmForwardOptions({ encrypted: false }, 'main')).toEqual({ thread: 'main', forceEncrypted: false })
  })
})
