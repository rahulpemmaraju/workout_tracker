import { describe, expect, it } from 'vitest'
import { formatWeight, plateBreakdown, roundWeight } from './weights'

describe('roundWeight', () => {
  it('rounds to the nearest increment', () => {
    expect(roundWeight(178.75, 5)).toBe(180)
    expect(roundWeight(177.4, 5)).toBe(175)
    expect(roundWeight(81.3, 2.5)).toBe(82.5)
    expect(roundWeight(80.1, 2.5)).toBe(80)
    expect(roundWeight(61.9, 1.25)).toBe(62.5)
  })
  it('passes through when increment is 0', () => {
    expect(roundWeight(101.23, 0)).toBe(101.23)
  })
})

describe('plateBreakdown', () => {
  const lb = [45, 35, 25, 10, 5, 2.5]
  it('loads standard lb weights', () => {
    expect(plateBreakdown(225, 45, lb)).toMatchObject({ perSide: [45, 45], ok: true })
    expect(plateBreakdown(185, 45, lb)).toMatchObject({ perSide: [45, 25], ok: true })
    expect(plateBreakdown(140, 45, lb)).toMatchObject({ perSide: [45, 2.5], ok: true })
  })
  it('handles the empty bar', () => {
    expect(plateBreakdown(45, 45, lb)).toMatchObject({ perSide: [], ok: true, belowBar: false })
  })
  it('flags weights below the bar', () => {
    expect(plateBreakdown(30, 45, lb)).toMatchObject({ ok: false, belowBar: true })
  })
  it('reports a remainder for weights that cannot be made', () => {
    const r = plateBreakdown(142, 45, lb)
    expect(r.ok).toBe(false)
    expect(r.perSide).toEqual([45, 2.5])
    expect(r.remainder).toBe(1)
  })
  it('works with kg plates and fractional sizes', () => {
    expect(plateBreakdown(102.5, 20, [25, 20, 15, 10, 5, 2.5, 1.25])).toMatchObject({
      perSide: [25, 15, 1.25],
      ok: true,
    })
  })
})

describe('formatWeight', () => {
  it('drops trailing zeros', () => {
    expect(formatWeight(180)).toBe('180')
    expect(formatWeight(82.5)).toBe('82.5')
    expect(formatWeight(0.1 + 0.2)).toBe('0.3')
  })
})
