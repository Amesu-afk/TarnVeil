import { describe, expect, it } from 'vitest'
import { microphoneIssueFromError } from './microphoneIssue'

function namedError(name: string, message = ''): Error {
  const error = new Error(message)
  error.name = name
  return error
}

describe('microphoneIssueFromError', () => {
  it('recognizes a browser permission denial', () => {
    expect(microphoneIssueFromError(namedError('NotAllowedError'))).toBe('permission-denied')
    expect(microphoneIssueFromError(new Error('Permission denied by system'))).toBe('permission-denied')
  })

  it('keeps missing and generic device failures separate', () => {
    expect(microphoneIssueFromError(namedError('NotFoundError'))).toBe('not-found')
    expect(microphoneIssueFromError(namedError('NotReadableError'))).toBe('unavailable')
    expect(microphoneIssueFromError(null)).toBeNull()
  })
})
