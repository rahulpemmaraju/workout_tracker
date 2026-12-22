import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Per-user state lives outside the repo so tokens can never be committed. */
export const CONFIG_DIR = process.env.WT_CONFIG_DIR ?? join(homedir(), '.config', 'workout-tracker')
export const TOKEN_FILE = join(CONFIG_DIR, 'cli-token.json')
export const SHEET_FILE = join(CONFIG_DIR, 'sheet.json')
export const BACKUP_DIR = join(CONFIG_DIR, 'backups')

export function ensureDir(dir: string) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** Load KEY=VALUE pairs from .env / .env.local without overriding real env vars. */
export function loadDotEnv() {
  for (const f of ['.env', '.env.local']) {
    const p = join(ROOT, f)
    if (!existsSync(p)) continue
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!m || line.trimStart().startsWith('#')) continue
      const v = m[2].replace(/^(['"])(.*)\1$/, '$2')
      if (process.env[m[1]] === undefined) process.env[m[1]] = v
    }
  }
}
