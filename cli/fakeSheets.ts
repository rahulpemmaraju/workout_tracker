// In-memory stand-in for the Sheets/Drive REST API, for tests. Install with installFakeSheets().
import type { Cell } from '../src/lib/types'

export interface FakeDb {
  id: string
  tabs: Record<string, Cell[][]>
}

const parseRange = (r: string) => {
  const m = decodeURIComponent(r).match(/^'((?:[^']|'')+)'(?:!(.*))?$/)
  if (!m) throw new Error(`bad range ${r}`)
  return { tab: m[1].replace(/''/g, "'"), cells: m[2] ?? null }
}

export function fakeFetch(db: FakeDb) {
  const writeAt = (tab: string, values: Cell[][]) => {
    const cur = db.tabs[tab] ?? []
    values.forEach((row, i) => (cur[i] = [...row, ...(cur[i] ?? []).slice(row.length)]))
    db.tabs[tab] = cur
  }
  return async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(input))
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : null
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (u.hostname === 'www.googleapis.com') return ok({ files: [{ id: db.id }] })
    const rest = u.pathname.replace(`/v4/spreadsheets/${db.id}`, '')
    if (method === 'GET' && rest === '') return ok({ sheets: Object.keys(db.tabs).map((title) => ({ properties: { title } })) })
    if (method === 'POST' && rest === ':batchUpdate') {
      for (const r of body.requests) if (r.addSheet) db.tabs[r.addSheet.properties.title] = []
      return ok({})
    }
    if (method === 'POST' && rest === '/values:batchUpdate') {
      for (const d of body.data) writeAt(parseRange(d.range).tab, d.values)
      return ok({})
    }
    if (method === 'GET' && rest === '/values:batchGet') {
      return ok({ valueRanges: u.searchParams.getAll('ranges').map((r) => ({ values: db.tabs[parseRange(r).tab] })) })
    }
    const m = rest.match(/^\/values\/([^:]+)(:append|:clear)?$/)
    if (m) {
      const { tab, cells } = parseRange(m[1])
      if (method === 'GET') return ok({ values: cells === '1:1' ? (db.tabs[tab] ?? []).slice(0, 1) : db.tabs[tab] })
      if (method === 'PUT') {
        writeAt(tab, body.values)
        return ok({})
      }
      if (m[2] === ':append') {
        db.tabs[tab].push(...body.values)
        return ok({})
      }
      if (m[2] === ':clear') {
        const from = Number(cells!.match(/^A(\d+)/)![1])
        db.tabs[tab] = db.tabs[tab].slice(0, from - 1)
        return ok({})
      }
    }
    throw new Error(`fake sheets: unhandled ${method} ${u.pathname}`)
  }
}
