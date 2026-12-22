// Downloads free-exercise-db (public domain, https://github.com/yuhonas/free-exercise-db) and writes a
// trimmed copy to src/data/exercises.json. Run with: npm run exercises:update
import { writeFileSync } from 'node:fs'

const SRC = 'https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json'
const OUT = new URL('../src/data/exercises.json', import.meta.url)

const res = await fetch(SRC)
if (!res.ok) throw new Error(`Download failed: ${res.status}`)
const data = await res.json()
if (!Array.isArray(data)) throw new Error('Unexpected format')

const str = (v) => (typeof v === 'string' ? v : '')
const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
const trimmed = data
  .filter((x) => x && str(x.id) && str(x.name))
  .map((x) => ({
    id: str(x.id),
    name: str(x.name),
    primary: arr(x.primaryMuscles),
    secondary: arr(x.secondaryMuscles),
    equipment: str(x.equipment),
    force: str(x.force),
    mechanic: str(x.mechanic),
    category: str(x.category),
    images: arr(x.images).slice(0, 2),
  }))
  .sort((a, b) => a.name.localeCompare(b.name))

writeFileSync(OUT, JSON.stringify(trimmed) + '\n')
console.log(`Wrote ${trimmed.length} exercises to src/data/exercises.json`)
