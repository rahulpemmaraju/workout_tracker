import type { Cell } from '../types'
import { HEADERS, TABS, headerIndex, objectToRow, type TabName } from '../sheetSchema'
import { AuthRequiredError, NetworkError } from './errors'

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
const DRIVE = 'https://www.googleapis.com/drive/v3/files'
export const SPREADSHEET_TITLE = 'Workout Tracker'

export { NetworkError }

// The token source is injected so this module runs both in the browser (GIS) and in Node (CLI).
let tokenProvider: () => string | Promise<string> = () => {
  throw new AuthRequiredError()
}
let onUnauthorized: () => void = () => {}

export function configureSheets(opts: { getToken: () => string | Promise<string>; onUnauthorized?: () => void }) {
  tokenProvider = opts.getToken
  onUnauthorized = opts.onUnauthorized ?? (() => {})
}

async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = await tokenProvider()
  let res: Response
  try {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
    })
  } catch {
    throw new NetworkError()
  }
  if (res.status === 401) {
    onUnauthorized()
    throw new AuthRequiredError('Google session expired')
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const body = (await res.json()) as { error?: { message?: string } }
      msg = body?.error?.message ?? msg
    } catch {
      /* ignore */
    }
    throw new Error(`Google API error: ${msg}`)
  }
  return (await res.json()) as T
}

const q = (tab: string) => `'${tab.replace(/'/g, "''")}'`
const enc = encodeURIComponent

/** Find this app's tracker sheet. drive.file only lists files this app created. */
export async function findSpreadsheet(): Promise<string | null> {
  const query = `name='${SPREADSHEET_TITLE}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
  const r = await api<{ files: { id: string }[] }>(
    `${DRIVE}?q=${enc(query)}&orderBy=modifiedTime desc&fields=files(id)&pageSize=1`,
  )
  return r.files[0]?.id ?? null
}

export async function createSpreadsheet(tabs: Record<TabName, Cell[][]>): Promise<string> {
  const names = Object.keys(tabs) as TabName[]
  const created = await api<{ spreadsheetId: string; sheets: { properties: { sheetId: number; title: string } }[] }>(
    SHEETS,
    {
      method: 'POST',
      body: JSON.stringify({
        properties: { title: SPREADSHEET_TITLE },
        sheets: names.map((title) => ({ properties: { title, gridProperties: { frozenRowCount: 1 } } })),
      }),
    },
  )
  const id = created.spreadsheetId
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: names.map((t) => ({ range: `${q(t)}!A1`, values: tabs[t] })),
    }),
  })
  // Bold header rows (cosmetic, ignore failures).
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: created.sheets.map((s) => ({
        repeatCell: {
          range: { sheetId: s.properties.sheetId, startRowIndex: 0, endRowIndex: 1 },
          cell: { userEnteredFormat: { textFormat: { bold: true } } },
          fields: 'userEnteredFormat.textFormat.bold',
        },
      })),
    }),
  }).catch(() => undefined)
  return id
}

/** Read whole tabs in one request. Tabs that don't exist come back missing. */
export async function readTabs(id: string, tabs: readonly string[]): Promise<Partial<Record<string, Cell[][]>>> {
  const meta = await api<{ sheets: { properties: { title: string } }[] }>(
    `${SHEETS}/${id}?fields=sheets.properties.title`,
  )
  const existing = new Set(meta.sheets.map((s) => s.properties.title))
  const wanted = tabs.filter((t) => existing.has(t))
  if (wanted.length === 0) return {}
  const ranges = wanted.map((t) => `ranges=${enc(q(t))}`).join('&')
  const r = await api<{ valueRanges: { values?: Cell[][] }[] }>(
    `${SHEETS}/${id}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE`,
  )
  const out: Partial<Record<string, Cell[][]>> = {}
  wanted.forEach((t, i) => (out[t] = r.valueRanges[i]?.values ?? []))
  return out
}

export async function readTab(id: string, tab: TabName): Promise<Cell[][]> {
  const r = await api<{ values?: Cell[][] }>(
    `${SHEETS}/${id}/values/${enc(q(tab))}?valueRenderOption=UNFORMATTED_VALUE`,
  )
  return r.values ?? []
}

export async function writeTab(id: string, tab: TabName, values: Cell[][]): Promise<void> {
  await api(`${SHEETS}/${id}/values/${enc(`${q(tab)}!A1`)}?valueInputOption=RAW`, {
    method: 'PUT',
    body: JSON.stringify({ values: values.map((r) => r.map((c) => c ?? '')) }),
  })
}

export async function appendRows(id: string, tab: TabName, rows: Cell[][]): Promise<void> {
  if (rows.length === 0) return
  await api(
    `${SHEETS}/${id}/values/${enc(`${q(tab)}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    { method: 'POST', body: JSON.stringify({ values: rows.map((r) => r.map((c) => c ?? '')) }) },
  )
}

/**
 * Append objects as rows, matched to the tab's header by name. A new tab, or one from an older version
 * missing columns (e.g. Log without `workout`), gets the missing columns added to its header first.
 */
export async function appendObjects(id: string, tab: TabName, objects: Record<string, Cell>[]): Promise<void> {
  if (objects.length === 0) return
  let header = await readHeader(id, tab)
  const have = headerIndex(header)
  const missing = [...new Set([...HEADERS[tab], ...objects.flatMap(Object.keys)])].filter((k) => !have.has(k))
  if (header.length === 0 || missing.some((k) => objects.some((o) => o[k] != null && o[k] !== ''))) {
    header = [...header, ...missing]
    await writeTab(id, tab, [header])
  }
  await appendRows(id, tab, objects.map((o) => objectToRow(header, o)))
}

/** Add any missing app tabs (e.g. if the user deleted Log or TMHistory). */
export async function ensureTabs(id: string): Promise<void> {
  const meta = await api<{ sheets: { properties: { title: string } }[] }>(
    `${SHEETS}/${id}?fields=sheets.properties.title`,
  )
  const existing = new Set(meta.sheets.map((s) => s.properties.title))
  const missing = Object.values(TABS).filter((t) => !existing.has(t))
  if (missing.length === 0) return
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })),
    }),
  })
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: missing.map((t) => ({ range: `${q(t)}!A1`, values: [HEADERS[t]] })),
    }),
  })
}

export const sheetUrl = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`

export async function readHeader(id: string, tab: TabName): Promise<Cell[]> {
  const r = await api<{ values?: Cell[][] }>(`${SHEETS}/${id}/values/${enc(`${q(tab)}!1:1`)}`)
  return r.values?.[0] ?? []
}

/** Clear a range, e.g. leftover rows after rewriting a tab with fewer rows. */
export async function clearRange(id: string, range: string): Promise<void> {
  await api(`${SHEETS}/${id}/values/${enc(range)}:clear`, { method: 'POST', body: '{}' })
}

/** Rewrite a whole tab: write the grid from A1 and clear any rows below it. */
export async function replaceTab(id: string, tab: TabName, values: Cell[][]): Promise<void> {
  await writeTab(id, tab, values)
  await clearRange(id, `${q(tab)}!A${values.length + 1}:ZZZ`)
}
