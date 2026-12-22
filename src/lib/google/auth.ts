// Google Identity Services token flow, browser only (no backend, no refresh tokens).
// Tokens last ~1h. The token is kept in localStorage until it expires, so reloading
// the PWA doesn't need a popup.

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const STORAGE_KEY = 'wt.token'
const EXPIRY_MARGIN_MS = 60_000

interface TokenResponse {
  access_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}
interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void
}
declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string
            scope: string
            callback: (r: TokenResponse) => void
            error_callback?: (e: { type: string; message?: string }) => void
          }): TokenClient
          revoke(token: string, done?: () => void): void
        }
      }
    }
  }
}

import { AuthRequiredError } from './errors'
export { AuthRequiredError }

interface StoredToken {
  token: string
  expiresAt: number
}

let current: StoredToken | null = (() => {
  try {
    const t = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as StoredToken | null
    return t && t.expiresAt > Date.now() + EXPIRY_MARGIN_MS ? t : null
  } catch {
    return null
  }
})()

let client: TokenClient | null = null
let pending: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null
let scriptPromise: Promise<void> | null = null

export const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined

/** Load the GIS script. Call early (on app start) so sign-in can run synchronously inside a click. */
export function loadGis(): Promise<void> {
  if (window.google?.accounts) return Promise.resolve()
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      scriptPromise = null
      reject(new Error('Could not load Google sign-in (offline?)'))
    }
    document.head.appendChild(s)
  })
  return scriptPromise
}

function getClient(): TokenClient {
  if (client) return client
  if (!clientId) throw new Error('VITE_GOOGLE_CLIENT_ID is not set (see README).')
  if (!window.google?.accounts) throw new Error('Google sign-in is still loading. Try again in a moment.')
  client = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPE,
    callback: (r) => {
      const p = pending
      pending = null
      if (r.error || !r.access_token) {
        p?.reject(new AuthRequiredError(r.error_description || r.error || 'Sign-in failed'))
        return
      }
      current = { token: r.access_token, expiresAt: Date.now() + (r.expires_in ?? 3600) * 1000 }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
      p?.resolve(r.access_token)
    },
    error_callback: (e) => {
      const p = pending
      pending = null
      p?.reject(new AuthRequiredError(e.message || e.type))
    },
  })
  return client
}

export function hasValidToken(): boolean {
  return current != null && current.expiresAt > Date.now() + EXPIRY_MARGIN_MS
}

/** A valid token, or AuthRequiredError. Never opens a popup. */
export function getToken(): string {
  if (hasValidToken()) return current!.token
  throw new AuthRequiredError()
}

/**
 * Get a token, opening the Google popup if needed.
 * Call it synchronously at the start of a click handler, or browsers may block the popup.
 * `prompt: ''` skips the consent screen when the user has already granted access.
 */
export function signIn(interactive: 'consent' | 'silent' = 'silent'): Promise<string> {
  if (interactive === 'silent' && hasValidToken()) return Promise.resolve(current!.token)
  let c: TokenClient
  try {
    c = getClient()
  } catch (e) {
    return Promise.reject(e)
  }
  pending?.reject(new AuthRequiredError('Superseded by a newer sign-in'))
  return new Promise<string>((resolve, reject) => {
    pending = { resolve, reject }
    c.requestAccessToken({ prompt: interactive === 'consent' ? 'consent' : '' })
  })
}

export function signOut() {
  if (current && window.google?.accounts) window.google.accounts.oauth2.revoke(current.token)
  current = null
  localStorage.removeItem(STORAGE_KEY)
}

/** Forget the token (e.g. after a 401) without revoking it. */
export function invalidateToken() {
  current = null
  localStorage.removeItem(STORAGE_KEY)
}
