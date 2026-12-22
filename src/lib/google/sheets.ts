import type { Cell } from '../types'
import type { Book } from '../layout'
import { a1, type CellWrite, type Step } from '../edits'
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

interface SheetMeta {
  properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } }
}

/**
 * Read every tab. UNFORMATTED_VALUE gives formulas' results (for the app); FORMULA gives the formulas
 * themselves (for planning writes, so a formula is never overwritten by its value).
 */
export async function readBook(id: string, render: 'UNFORMATTED_VALUE' | 'FORMULA' = 'UNFORMATTED_VALUE'): Promise<Book> {
  const meta = await api<{ sheets: SheetMeta[] }>(`${SHEETS}/${id}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`)
  const tabs = meta.sheets.map((s) => s.properties)
  if (tabs.length === 0) return { tabs: [] }
  const ranges = tabs.map((t) => `ranges=${enc(q(t.title))}`).join('&')
  const r = await api<{ valueRanges: { values?: Cell[][] }[] }>(`${SHEETS}/${id}/values:batchGet?${ranges}&valueRenderOption=${render}`)
  return {
    tabs: tabs.map((t, i) => ({
      title: t.title,
      sheetId: t.sheetId,
      values: r.valueRanges[i]?.values ?? [],
      rowCount: t.gridProperties?.rowCount ?? 1000,
      colCount: t.gridProperties?.columnCount ?? 26,
    })),
  }
}

/** Cell writes as ranges: consecutive rows of one column become one range. */
function ranges(writes: CellWrite[]) {
  const out: { range: string; values: Cell[][] }[] = []
  let cur: { tab: string; col: number; row0: number; values: Cell[] } | null = null
  const flushCur = () => {
    if (cur) out.push({ range: `${q(cur.tab)}!${a1(cur.row0, cur.col)}:${a1(cur.row0 + cur.values.length - 1, cur.col)}`, values: cur.values.map((v) => [v ?? '']) })
  }
  for (const w of writes) {
    if (cur && cur.tab === w.tab && cur.col === w.col && cur.row0 + cur.values.length === w.row) cur.values.push(w.value)
    else {
      flushCur()
      cur = { tab: w.tab, col: w.col, row0: w.row, values: [w.value] }
    }
  }
  flushCur()
  return out
}

/** Send a plan's steps in order. */
export async function execute(id: string, steps: Step[]): Promise<void> {
  for (const step of steps) {
    if (step.kind === 'structure') {
      if (step.requests.length) await api(`${SHEETS}/${id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: step.requests }) })
    } else if (step.writes.length) {
      await api(`${SHEETS}/${id}/values:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({ valueInputOption: 'RAW', data: ranges(step.writes) }),
      })
    }
  }
}

/** Create the tracker spreadsheet with these tabs (workout tabs get their header frozen). */
export async function createSpreadsheet(book: Book): Promise<string> {
  const sheets = book.tabs.map((t) => {
    const header = t.values.findIndex((r) => String(r[0] ?? '').toLowerCase() === 'exercise')
    return {
      properties: {
        sheetId: t.sheetId,
        title: t.title,
        gridProperties: { rowCount: t.rowCount, columnCount: t.colCount, ...(header >= 0 ? { frozenRowCount: header + 1, frozenColumnCount: 5 } : {}) },
      },
    }
  })
  const created = await api<{ spreadsheetId: string }>(SHEETS, {
    method: 'POST',
    body: JSON.stringify({ properties: { title: SPREADSHEET_TITLE }, sheets }),
  })
  const id = created.spreadsheetId
  await api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'RAW', data: book.tabs.map((t) => ({ range: `${q(t.title)}!A1`, values: t.values.map((r) => r.map((c) => c ?? '')) })) }),
  })
  // Bold header rows (cosmetic, ignore failures).
  await api(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: book.tabs.flatMap((t) => {
        const header = t.values.findIndex((r) => String(r[0] ?? '').toLowerCase() === 'exercise')
        return header < 0 ? [] : [{
          repeatCell: {
            range: { sheetId: t.sheetId, startRowIndex: header, endRowIndex: header + 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: 'userEnteredFormat.textFormat.bold',
          },
        }]
      }),
    }),
  }).catch(() => undefined)
  return id
}

export const sheetUrl = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`

/** Replace a whole tab's values (CLI restore). Formulas from a FORMULA backup are restored as formulas. */
export async function restoreTab(id: string, tab: string, values: Cell[][], clearRows: number, clearCols: number): Promise<void> {
  await api(`${SHEETS}/${id}/values/${enc(`${q(tab)}!A1:${a1(Math.max(clearRows, 1) - 1, Math.max(clearCols, 1) - 1)}`)}:clear`, { method: 'POST', body: '{}' })
  if (values.length === 0) return
  await api(`${SHEETS}/${id}/values/${enc(`${q(tab)}!A1`)}?valueInputOption=USER_ENTERED`, {
    method: 'PUT',
    body: JSON.stringify({ values: values.map((r) => r.map((c) => c ?? '')) }),
  })
}
