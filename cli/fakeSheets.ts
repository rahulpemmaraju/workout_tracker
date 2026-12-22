// In-memory stand-in for the Sheets/Drive REST API, for tests: a Book that structural requests and cell
// writes are applied to (with the same simulator the app uses for optimistic updates).
import type { Cell } from '../src/lib/types'
import type { Book } from '../src/lib/layout'
import { applySteps, type CellWrite } from '../src/lib/edits'

export interface FakeDb {
  id: string
  book: Book
  /** Requests received, for assertions. */
  calls: string[]
}

const colIndex = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

/** `'Tab'!B3:C5` → tab and top-left cell (0-based). */
function parseRange(r: string) {
  const m = decodeURIComponent(r).match(/^'((?:[^']|'')+)'(?:!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?)?$/)
  if (!m) throw new Error(`fake sheets: bad range ${r}`)
  return {
    tab: m[1].replace(/''/g, "'"),
    row: m[3] ? Number(m[3]) - 1 : 0,
    col: m[2] ? colIndex(m[2]) : 0,
    row2: m[5] ? Number(m[5]) - 1 : null,
    col2: m[4] ? colIndex(m[4]) : null,
  }
}

export function fakeFetch(db: FakeDb) {
  const writeGrid = (range: string, values: Cell[][]) => {
    const { tab, row, col } = parseRange(range)
    const writes: CellWrite[] = []
    values.forEach((r, i) => r.forEach((value, j) => writes.push({ tab, row: row + i, col: col + j, value })))
    db.book = applySteps(db.book, [{ kind: 'values', writes }])
  }
  return async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(input))
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : null
    db.calls.push(`${method} ${u.pathname.replace(`/v4/spreadsheets/${db.id}`, '')}`)
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (u.hostname === 'www.googleapis.com') return ok({ files: [{ id: db.id }] })
    const rest = u.pathname.replace(`/v4/spreadsheets/${db.id}`, '')
    if (method === 'GET' && rest === '') {
      return ok({
        sheets: db.book.tabs.map((t) => ({
          properties: { sheetId: t.sheetId, title: t.title, gridProperties: { rowCount: t.rowCount, columnCount: t.colCount } },
        })),
      })
    }
    if (method === 'POST' && rest === ':batchUpdate') {
      db.book = applySteps(db.book, [{ kind: 'structure', requests: body.requests }])
      return ok({})
    }
    if (method === 'POST' && rest === '/values:batchUpdate') {
      for (const d of body.data) writeGrid(d.range, d.values)
      return ok({})
    }
    if (method === 'GET' && rest === '/values:batchGet') {
      return ok({
        valueRanges: u.searchParams.getAll('ranges').map((r) => {
          const t = db.book.tabs.find((x) => x.title === parseRange(r).tab)
          return { values: t?.values.map((row) => row.slice()) }
        }),
      })
    }
    const m = rest.match(/^\/values\/([^:]+(?::[A-Z]+\d+)?)(:clear)?$/)
    if (m) {
      const range = decodeURIComponent(m[1])
      if (m[2] === ':clear') {
        const { tab, row, col, row2, col2 } = parseRange(range)
        const writes: CellWrite[] = []
        const t = db.book.tabs.find((x) => x.title === tab)!
        for (let i = row; i <= Math.min(row2 ?? t.rowCount - 1, t.rowCount - 1); i++) {
          for (let j = col; j <= Math.min(col2 ?? t.colCount - 1, t.colCount - 1); j++) if (t.values[i]?.[j] != null) writes.push({ tab, row: i, col: j, value: '' })
        }
        db.book = applySteps(db.book, [{ kind: 'values', writes }])
        return ok({})
      }
      if (method === 'PUT') {
        writeGrid(range, body.values)
        return ok({})
      }
    }
    throw new Error(`fake sheets: unhandled ${method} ${u.pathname}`)
  }
}
