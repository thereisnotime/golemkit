// Which subscription or API account a provider bills turns to, as a fingerprint, and the pure
// rules for a provider quota pause tied to that account. A pause hit on one account must not
// block another one (the owner switches tokens). Fingerprints never contain the credential.
import { createHash } from 'node:crypto'

/** First 12 hex chars of sha256(secret): enough to tell accounts apart, not to recover the secret. */
export function fingerprint (secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 12)
}

/**
 * The account id for a provider: the fingerprint of the credential it uses, or else of its login
 * profile (provider name and directory), or else of the provider name alone.
 */
export function accountFingerprint (provider: string, credential?: string, profileHome?: string): string {
  if (credential) return fingerprint(credential)
  if (profileHome) return fingerprint(`${provider}:profile:${profileHome}`)
  return fingerprint(`${provider}:provider`)
}

/** A provider quota pause as stored (`llm.quotaUntil`). */
export interface QuotaPause { until: number, account: string }

/** Reads the stored value. Old plain numbers (before accounts were tracked) come back with account null. */
export function readQuotaPause (v: unknown): { until: number, account: string | null } | null {
  if (typeof v === 'number' && Number.isFinite(v)) return { until: v, account: null }
  if (v && typeof v === 'object') {
    const o = v as { until?: unknown, account?: unknown }
    if (typeof o.until === 'number' && Number.isFinite(o.until)) return { until: o.until, account: typeof o.account === 'string' ? o.account : null }
  }
  return null
}

/**
 * What a stored pause means for the account in use now:
 * none (nothing stored), active (same account, not reset yet), expired (reset time passed),
 * other (hit on another account), unknown (an old value with no account: can't be matched).
 */
export function quotaState (pause: { until: number, account: string | null } | null, current: string, now: number): 'none' | 'active' | 'expired' | 'other' | 'unknown' {
  if (!pause) return 'none'
  if (pause.until <= now) return 'expired'
  if (pause.account === null) return 'unknown'
  return pause.account === current ? 'active' : 'other'
}
