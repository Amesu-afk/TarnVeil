export type DmForwardThread = 'main' | 'secret'

export interface ForwardableDmMessage {
  encrypted?: boolean
}

// Forwarding must never lower the privacy mode of the source message. Secret
// stays secret; legacy E2EE in main must be encrypted again instead of falling
// back to server-readable plaintext.
export function dmForwardOptions(message: ForwardableDmMessage, thread: DmForwardThread) {
  return { thread, forceEncrypted: message.encrypted === true }
}
