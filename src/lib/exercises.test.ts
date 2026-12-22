import { describe, expect, it } from 'vitest'
import db from '../data/exercises.json'
import { matchExercise, searchExercises, similarExercises, type Exercise } from './exercises'

const lib = db as Exercise[]

describe('exercise library', () => {
  it('matches common gym names', () => {
    const m = (n: string) => matchExercise(n, lib)?.name
    expect(m('Squat')).toBe('Barbell Squat')
    expect(m('Bench')).toBe('Barbell Bench Press - Medium Grip')
    expect(m('OHP')).toBe('Standing Military Press')
    expect(m('RDL')).toBe('Romanian Deadlift')
    expect(m('Chin-up')).toBe('Chin-Up')
    expect(m('Hanging Leg Raise')).toBe('Hanging Leg Raise')
    expect(m('Leg Curl')).toBe('Lying Leg Curls')
    expect(m('Seated leg curls')).toBe('Seated Leg Curl')
    expect(m('zzz frobnicate')).toBeUndefined()
  })

  it('suggests exercises for the same muscles', () => {
    const curl = matchExercise('Leg Curl', lib)!
    const sims = similarExercises(curl, lib)
    expect(sims.length).toBeGreaterThan(5)
    expect(sims.every((e) => e.primary.includes('hamstrings'))).toBe(true)
    expect(sims.map((e) => e.name)).toContain('Seated Leg Curl')
    const bench = similarExercises(matchExercise('Bench', lib)!, lib).map((e) => e.name)
    expect(bench.slice(0, 15).some((n) => /Dumbbell Bench Press|Incline/.test(n))).toBe(true)
  })

  it('searches by word prefixes', () => {
    expect(searchExercises('inc db', lib).map((e) => e.name)).toContain('Incline Dumbbell Press')
    expect(searchExercises('incl dumb', lib).map((e) => e.name)).toContain('Incline Dumbbell Press')
    expect(searchExercises('good morn', lib)[0].name).toBe('Good Morning')
  })
})
