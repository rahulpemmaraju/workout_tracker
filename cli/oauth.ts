// OAuth for the CLI: "Desktop app" client, loopback redirect + PKCE, refresh token kept in
// ~/.config/workout-tracker/cli-token.json (mode 600). Uses the same Cloud project as the web app,
// so drive.file covers the spreadsheet the app created.

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { CONFIG_DIR, TOKEN_FILE, ensureDir } from './config'
import { AuthRequiredError } from '../src/lib/google/errors'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

export const scope = () =>
  process.env.WT_CLI_SCOPE === 'spreadsheets'
    ? 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file'
    : 'https://www.googleapis.com/auth/drive.file'

interface StoredToken {
  refresh_token: string
  access_token?: string
  expires_at?: number
  scope?: string
}

function clientCreds() {
  const id = process.env.CLI_GOOGLE_CLIENT_ID
  const secret = process.env.CLI_GOOGLE_CLIENT_SECRET
  if (!id || !secret) {
    throw new Error(
      'CLI_GOOGLE_CLIENT_ID / CLI_GOOGLE_CLIENT_SECRET are not set in .env.\n' +
        'Create a "Desktop app" OAuth client in the same Google Cloud project (see README → CLI).',
    )
  }
  return { id, secret }
}

const b64url = (b: Buffer) => b.toString('base64url')

function load(): StoredToken | null {
  if (!existsSync(TOKEN_FILE)) return null
  try {
    return JSON.parse(readFileSync(TOKEN_FILE, 'utf8')) as StoredToken
  } catch {
    return null
  }
}

function save(t: StoredToken) {
  ensureDir(CONFIG_DIR)
  writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2), { mode: 0o600 })
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  })
  const body = (await res.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    scope?: string
    error?: string
    error_description?: string
  }
  if (!res.ok || !body.access_token) {
    const msg = body.error_description || body.error || res.statusText
    if (body.error === 'invalid_grant') throw new AuthRequiredError(`Google login expired (${msg}). Run: npm run sheet -- auth`)
    throw new Error(`Token request failed: ${msg}`)
  }
  return body
}

/** Interactive browser login. Prints the URL and tries to open it. */
export async function login(log: (s: string) => void): Promise<void> {
  const { id, secret } = clientCreds()
  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))

  const code = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const err = url.searchParams.get('error')
      const c = url.searchParams.get('code')
      const ok = !err && c && url.searchParams.get('state') === state
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html' })
      res.end(ok ? '<h2>Workout Tracker CLI is signed in.</h2>You can close this tab.' : `<h2>Sign-in failed</h2>${err ?? 'bad state'}`)
      server.close()
      clearTimeout(timer)
      if (ok) resolve({ code: c!, redirect })
      else reject(new Error(`Sign-in failed: ${err ?? 'state mismatch'}`))
    })
    let redirect = ''
    const timer = setTimeout(() => {
      server.close()
      reject(new Error('Timed out waiting for Google sign-in (3 min).'))
    }, 180_000)
    server.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const url = `${AUTH_URL}?${new URLSearchParams({
        client_id: id,
        redirect_uri: redirect,
        response_type: 'code',
        scope: scope(),
        code_challenge: challenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
        state,
      })}`
      log(`Opening Google sign-in in your browser. If it doesn't open, visit:\n${url}\n`)
      if (process.platform === 'darwin') spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
      else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref()
      else spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
    })
  })

  const t = await tokenRequest({
    code: code.code,
    client_id: id,
    client_secret: secret,
    redirect_uri: code.redirect,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  })
  if (!t.refresh_token) throw new Error('Google did not return a refresh token. Try again.')
  save({ refresh_token: t.refresh_token, access_token: t.access_token, expires_at: Date.now() + (t.expires_in ?? 3600) * 1000, scope: t.scope })
  log('Signed in. Token saved to ' + TOKEN_FILE)
}

/** A valid access token, refreshing if needed. Never opens a browser. */
export async function getAccessToken(): Promise<string> {
  const t = load()
  if (!t) throw new AuthRequiredError('The CLI is not signed in. Run: npm run sheet -- auth')
  if (t.access_token && (t.expires_at ?? 0) > Date.now() + 60_000) return t.access_token
  const { id, secret } = clientCreds()
  const r = await tokenRequest({ client_id: id, client_secret: secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' })
  save({ ...t, access_token: r.access_token, expires_at: Date.now() + (r.expires_in ?? 3600) * 1000 })
  return r.access_token!
}
