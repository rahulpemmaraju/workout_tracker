import { describe, expect, it } from 'vitest'
import {
  formatLog, formatPrescription, formatProgressionRef, formatSets, parseLog, parsePrescription, parseProgressionRef, parseTemplateCell,
} from './notation'

const sets = (c: string | number) => parseLog(c).sets.map((s) => `${s.weight ?? '-'}x${s.reps}${s.amrap ? '+' : ''}`)

describe('log cells', () => {
  it('reads the usual ways of writing sets', () => {
    expect(sets('225x5, 205x8, 205x8')).toEqual(['225x5', '205x8', '205x8'])
    expect(sets('155x8x3')).toEqual(['155x8', '155x8', '155x8'])
    expect(sets('70x12,12,11')).toEqual(['70x12', '70x12', '70x11'])
    expect(sets('140x5 165x5 185x9')).toEqual(['140x5', '165x5', '185x9'])
    expect(sets('185 x 5')).toEqual(['185x5'])
    expect(sets('3x8@155')).toEqual(['155x8', '155x8', '155x8'])
    expect(sets('185x5+')).toEqual(['185x5+'])
    expect(sets('22.5kgx10')).toEqual(['22.5x10'])
  })

  it('bodyweight and weighted bodyweight', () => {
    expect(sets('BWx8, 8, 6')).toEqual(['-x8', '-x8', '-x6'])
    expect(sets('x12')).toEqual(['-x12'])
    expect(sets('BW+25x6')).toEqual(['25x6'])
    expect(sets(8)).toEqual(['-x8'])
  })

  it('week tags, swaps and comments', () => {
    expect(parseLog('W2 150x3, 175x3, 195x6')).toMatchObject({ week: 2, swap: null })
    expect(parseLog('Nordic Curl: BWx6,6,5 (hamstrings cooked)')).toMatchObject({ swap: 'Nordic Curl', comment: 'hamstrings cooked' })
    expect(sets('Nordic Curl: BWx6,6,5')).toEqual(['-x6', '-x6', '-x5'])
    expect(parseLog('W1 Front Squat: 135x5')).toMatchObject({ week: 1, swap: 'Front Squat' })
  })

  it('keeps going past what it can’t read', () => {
    const p = parseLog('225x5 ugh 205x8')
    expect(p.bad).toEqual(['ugh'])
    expect(p.sets).toHaveLength(2)
  })

  it('writes sets compactly and reads them back the same', () => {
    const cases = [
      [{ weight: 140, reps: 5 }, { weight: 165, reps: 5 }, { weight: 185, reps: 9 }],
      [{ weight: 155, reps: 8 }, { weight: 155, reps: 8 }, { weight: 155, reps: 8 }],
      [{ weight: 70, reps: 12 }, { weight: 70, reps: 12 }, { weight: 70, reps: 11 }],
      [{ weight: null, reps: 8 }, { weight: null, reps: 6 }],
    ].map((c) => c.map((s) => ({ ...s, amrap: false })))
    expect(cases.map(formatSets)).toEqual(['140x5, 165x5, 185x9', '155x8x3', '70x12,12,11', 'x8,6'])
    for (const c of cases) expect(parseLog(formatSets(c)).sets).toEqual(c)
    expect(formatLog(cases[0], { week: 1 })).toBe('W1 140x5, 165x5, 185x9')
    expect(formatLog(cases[3], { swap: 'Nordic Curl' })).toBe('Nordic Curl: x8,6')
  })
})

describe('prescriptions', () => {
  const parts = (s: string) => parsePrescription(s).parts.map((p) => `${p.sets}x${p.reps}${p.amrap ? '+' : ''}${p.pct != null ? `@${p.pct}%${p.baseLift ? ` ${p.baseLift}` : ''}` : p.weight != null ? `@${p.weight}` : ''}`)
  it('reads sets x reps with optional loads', () => {
    expect(parts('3x10-12')).toEqual(['3x10-12'])
    expect(parts('1x5, 3x8')).toEqual(['1x5', '3x8'])
    expect(parts('5x10 @50%')).toEqual(['5x10@50%'])
    expect(parts('3 × 8 @ 135')).toEqual(['3x8@135'])
    expect(parts('1x5+ @85%')).toEqual(['1x5+@85%'])
    expect(parts('2x5 @60% of Back Squat')).toEqual(['2x5@60% Back Squat'])
    expect(parts('3xAMRAP')).toEqual(['3xAMRAP'])
    expect(parts('1x?')).toEqual(['1x']) // reps not set; it's what formatPrescription writes for blank reps
    expect(formatPrescription(parsePrescription('1x?').parts)).toBe('1x?')
    expect(parsePrescription('heavy-ish').bad).toEqual(['heavy-ish'])
  })
  it('writes them back; an implicit top set stays implicit', () => {
    const p = parsePrescription('1x5, 3x8').parts
    p[0].pct = 100
    expect(formatPrescription(p, true)).toBe('1x5, 3x8')
    expect(formatPrescription(p, false)).toBe('1x5 @100%, 3x8')
    expect(formatPrescription(parsePrescription('2x5 @60% of Back Squat, 3x8 @135').parts)).toBe('2x5 @60% of Back Squat, 3x8 @135')
  })
})

describe('templates and the progression column', () => {
  it('template cells', () => {
    expect(parseTemplateCell('65% x5')).toMatchObject({ pct: 65, reps: '5', sets: 1, amrap: false })
    expect(parseTemplateCell('85% x5+')).toMatchObject({ pct: 85, amrap: true })
    expect(parseTemplateCell('50% x10 x5')).toMatchObject({ pct: 50, reps: '10', sets: 5 })
    expect(parseTemplateCell('5x10 @50%')).toMatchObject({ pct: 50, reps: '10', sets: 5 })
    expect(parseTemplateCell('nope')).toBeNull()
  })
  it('progression refs', () => {
    expect(parseProgressionRef('5/3/1')).toEqual({ template: '5/3/1', increment: null })
    expect(parseProgressionRef('+5')).toEqual({ template: '', increment: 5 })
    expect(parseProgressionRef('5/3/1 +5')).toEqual({ template: '5/3/1', increment: 5 })
    expect(parseProgressionRef('linear +2.5 kg')).toEqual({ template: '', increment: 2.5 })
    expect(formatProgressionRef({ template: '5/3/1', increment: 5 })).toBe('5/3/1 +5')
  })
})
