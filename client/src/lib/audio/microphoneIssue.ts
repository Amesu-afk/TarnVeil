export type MicrophoneIssue = 'permission-denied' | 'not-found' | 'unavailable' | null

const PERMISSION_ERROR_NAMES = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'SecurityError',
])

const MISSING_DEVICE_ERROR_NAMES = new Set([
  'NotFoundError',
  'DevicesNotFoundError',
])

/**
 * Browser capture errors need different UI. A denied permission can be fixed
 * in the site controls, while a missing/busy device needs another message.
 */
export function microphoneIssueFromError(error: Error | null): MicrophoneIssue {
  if (!error) return null

  if (
    PERMISSION_ERROR_NAMES.has(error.name)
    || /permission (?:denied|dismissed)|not allowed/i.test(error.message)
  ) {
    return 'permission-denied'
  }

  if (
    MISSING_DEVICE_ERROR_NAMES.has(error.name)
    || /device(?:s)? not found|no (?:audio )?input device/i.test(error.message)
  ) {
    return 'not-found'
  }

  return 'unavailable'
}
