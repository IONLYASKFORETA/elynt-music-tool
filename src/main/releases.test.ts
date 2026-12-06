import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Playbook } from '../shared/playbook'
import type { ReleaseWithPlan } from '../shared/release'
import { currentPlaybook } from '../shared/playbooks'
import { emptyProfile } from '../shared/profile'
import { buildPlan, isPostingStep } from '../shared/release-plan'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createProfileStore } from './profile'
import { createReleaseStore } from './releases'
import { createTrackLibrary, type TrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let tracks: TrackLibrary
const fixedNow = () => new Date('2026-11-16T12:00:00.000Z')

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-releases-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  tracks = createTrackLibrary(db)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function store(playbooks?: readonly Playbook[]) {
  return createReleaseStore(db, { tracks, profile: createProfileStore(db), playbooks, now: fixedNow })
}

/** A playbook update: same step ids, new text and a new date for one step. */
function nextVersionOf(playbook: Playbook): Playbook {
  return {
    version: playbook.version + 1,
    steps: playbook.steps.map((s) =>
      s.id === 'upload-distrokid' ? { ...s, when: { offset: -35 }, phase: 'prep', what: 'Upload five weeks out.' } : s
    )
  }
}

describe('starting a release', () => {
  it('saves the release and its dated steps, recording the playbook version that built them', () => {
    const track = tracks.addFromMixdown('D:\\Music\\Neon Rain.wav')

    const started = store().start({ trackId: track.id, releaseDay: '2027-01-15' })

    expect(started.release).toMatchObject({
      trackId: track.id,
      trackTitle: 'Neon Rain',
      releaseDay: '2027-01-15',
      playbookVersion: currentPlaybook().version,
      status: 'active',
      startedAt: '2026-11-16T12:00:00.000Z'
    })
    expect(started.plan).toEqual(buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' }))
    expect(store().get(started.release.id)).toEqual(started)
  })

  it('lists releases, newest first', () => {
    const a = tracks.addFromMixdown('D:\\Music\\A.wav')
    const b = tracks.addFromMixdown('D:\\Music\\B.wav')
    store().start({ trackId: a.id, releaseDay: '2027-01-15' })
    store().start({ trackId: b.id, releaseDay: '2027-02-19' })

    expect(store().list().map((r) => [r.trackTitle, r.releaseDay])).toEqual([
      ['B', '2027-02-19'],
      ['A', '2027-01-15']
    ])
  })

  it.each([
    ['a track the suite does not know', 999, '2027-01-15', /No track with id 999/],
    ['a date that is not a calendar day', null, '2027-02-30', /release day/i],
    ['a date in the wrong format', null, '15/01/2027', /release day/i]
  ])('refuses %s', (_name, trackId, releaseDay, message) => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    expect(() => store().start({ trackId: trackId ?? track.id, releaseDay })).toThrow(message)
    expect(store().list()).toEqual([])
  })

  it('reads back as null for a release that does not exist', () => {
    expect(store().get(42)).toBeNull()
  })
})

describe('plan rules when starting a release (R2)', () => {
  // fixedNow is Monday 2026-11-16; the first Friday with 21 days' notice is 2026-12-11.
  it('keeps the per-release overrides and builds the plan with them', () => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    const started = store().start({
      trackId: track.id,
      releaseDay: '2027-01-15',
      overrides: { subgenre: 'drum-and-bass', budget: 100, goal: 'dj-support' }
    })

    expect(started.release.overrides).toEqual({ subgenre: 'drum-and-bass', budget: 100, goal: 'dj-support' })
    expect(started.plan).toMatchObject({
      subgenre: 'drum-and-bass',
      goal: 'dj-support',
      budget: { total: 100, curatorReviews: 50, djPool: 10, heldBack: 40 }
    })
    expect(store().get(started.release.id)).toEqual(started)
  })

  it.each([
    ['an unknown subgenre', { subgenre: 'polka' }, /subgenre/i],
    ['a negative budget', { budget: -5 }, /budget/i],
    ['an unknown goal', { goal: 'fame' }, /goal/i]
  ])('refuses %s', (_name, overrides, message) => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    expect(() =>
      store().start({ trackId: track.id, releaseDay: '2027-01-15', overrides: overrides as never })
    ).toThrow(message)
  })

  it('keeps a non-Friday release with its warning', () => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    const started = store().start({ trackId: track.id, releaseDay: '2027-01-13' })

    expect(started.plan.warnings.map((w) => [w.kind, w.suggestedDay])).toEqual([['not-friday', '2027-01-15']])
    expect(store().get(started.release.id)).toEqual(started)
  })

  it('refuses a short-notice release day until the owner agrees to a compressed plan', () => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    expect(() => store().start({ trackId: track.id, releaseDay: '2026-12-04' })).toThrow(/Fri 11 Dec 2026|2026-12-11/)
    expect(store().list()).toEqual([])

    const started = store().start({ trackId: track.id, releaseDay: '2026-12-04', compress: true })
    const ids = started.plan.steps.map((s) => s.stepId)

    expect(started.plan.compressed).toBe(true)
    expect(ids).not.toContain('spotify-pitch')
    expect(ids).not.toContain('spotify-pitch-deadline')
    expect(store().get(started.release.id)).toEqual(started)
  })

  it('refuses a release day already past', () => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')

    expect(() => store().start({ trackId: track.id, releaseDay: '2026-11-13', compress: true })).toThrow(/today/)
  })
})

describe('a running release (R2)', () => {
  it('shows steps the owner did not qualify for once the profile qualifies, and keeps them', () => {
    const profile = createProfileStore(db)
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')
    const started = store().start({ trackId: track.id, releaseDay: '2027-01-15' })
    expect(started.plan.steps.map((s) => s.stepId)).not.toContain('marquee')

    profile.save({
      ...emptyProfile(),
      audience: { followers: {}, spotifyMonthlyListeners: 5200, spotifyStreamsLast28Days: 1400 }
    })
    const grown = store().get(started.release.id)
    profile.save(emptyProfile())
    const later = store().get(started.release.id)

    expect(grown?.plan.steps.find((s) => s.stepId === 'marquee')).toMatchObject({ dueDate: '2027-01-22', status: 'open' })
    expect(grown?.plan.steps.find((s) => s.stepId === 'showcase')).toMatchObject({ dueDate: '2027-01-29' })
    expect(grown?.plan.steps.map((s) => s.dueDate)).toEqual([...(grown?.plan.steps.map((s) => s.dueDate) ?? [])].sort())
    expect(later?.plan.steps).toEqual(grown?.plan.steps)
  })

  it('never brings back an eligible step the plan dropped after a missed hard deadline', () => {
    const playbook: Playbook = {
      version: 1,
      steps: currentPlaybook().steps.filter((s) => ['distrokid-deadline', 'marquee'].includes(s.id))
    }
    const gated = { ...playbook.steps[1]!, dependsOn: ['distrokid-deadline'] }
    const withGatedDependent = { ...playbook, steps: [playbook.steps[0]!, gated] }
    createProfileStore(db).save({
      ...emptyProfile(),
      audience: { followers: {}, spotifyMonthlyListeners: 5200, spotifyStreamsLast28Days: 1400 }
    })
    let today = '2026-11-16'
    const s = createReleaseStore(db, {
      tracks,
      profile: createProfileStore(db),
      playbooks: [withGatedDependent],
      now: fixedNow,
      today: () => today
    })
    const started = s.start({ trackId: tracks.addFromMixdown('D:\\Music\\A.wav').id, releaseDay: '2027-01-15' })
    expect(started.plan.steps.map((x) => x.stepId)).toEqual(['distrokid-deadline', 'marquee'])

    today = '2026-12-28' // the R−21 deadline (2026-12-25) has passed
    const opened = s.openToday(started.release.id)

    expect(opened?.lost.map((l) => l.dropped)).toEqual([['marquee']])
    expect(s.get(started.release.id)?.plan.steps.map((x) => x.stepId)).toEqual(['distrokid-deadline'])
  })

  it('rebuilds the posting days when the owner changes the cadence, and keeps the new cadence', () => {
    const track = tracks.addFromMixdown('D:\\Music\\A.wav')
    const started = store().start({ trackId: track.id, releaseDay: '2027-01-15' })

    const changed = store().setCadence(started.release.id, { buildUp: 1, launch: 3, after: 0 })
    const posting = changed.plan.steps.filter((s) => isPostingStep(s.stepId)).map((s) => s.offset)

    expect(changed.plan.cadence).toEqual({ buildUp: 1, launch: 3, after: 0 })
    expect(posting).toEqual([-14, -7, -5, -3, 0, 2, 4, 7])
    expect(store().get(started.release.id)).toEqual(changed)
    expect(() => store().setCadence(started.release.id, { buildUp: 8, launch: 3, after: 0 })).toThrow(/0 to 7/)
  })
})

describe('an app update with a newer playbook', () => {
  it('leaves a plan already running on the version that built it, and builds new releases from the newest', () => {
    const v1 = currentPlaybook()
    const v2 = nextVersionOf(v1)
    const running = tracks.addFromMixdown('D:\\Music\\Running.wav')
    const before = store([v1]).start({ trackId: running.id, releaseDay: '2027-01-15' })

    const updated = store([v1, v2])
    const after = updated.get(before.release.id)
    const fresh = updated.start({ trackId: tracks.addFromMixdown('D:\\Music\\New.wav').id, releaseDay: '2027-01-15' })

    expect(after).toEqual(before)
    expect(after?.plan.steps.find((s) => s.stepId === 'upload-distrokid')).toMatchObject({ dueDate: '2026-12-18' })
    expect(fresh.release.playbookVersion).toBe(v2.version)
    expect(fresh.plan.steps.find((s) => s.stepId === 'upload-distrokid')).toMatchObject({
      dueDate: '2026-12-11',
      step: { what: 'Upload five weeks out.' }
    })
  })
})

describe('step actions and today', () => {
  let today = '2026-12-01'
  const todayStore = () =>
    createReleaseStore(db, { tracks, profile: createProfileStore(db), now: fixedNow, today: () => today })
  const stepOf = (r: ReleaseWithPlan, id: string) => r.plan.steps.find((s) => s.stepId === id)

  function started() {
    today = '2026-12-01'
    const track = tracks.addFromMixdown('D:\\Music\\Neon Rain.wav')
    return todayStore().start({ trackId: track.id, releaseDay: '2027-01-15' }).release.id
  }

  it('saves done, skip and move, and reads them back', () => {
    const id = started()
    const s = todayStore()

    s.actOnStep(id, 'finish-master', { kind: 'done' })
    s.actOnStep(id, 'make-canvas', { kind: 'skip' })
    const after = s.actOnStep(id, 'finish-artwork', { kind: 'move', to: '2026-12-20' })

    expect(after.today).toBe('2026-12-01')
    const read = todayStore().get(id)!
    expect(read).toEqual({ release: after.release, plan: after.plan })
    expect(stepOf(read, 'finish-master')?.status).toBe('done')
    expect(stepOf(read, 'make-canvas')?.status).toBe('skipped')
    expect(stepOf(read, 'finish-artwork')).toMatchObject({ dueDate: '2026-12-20', movedFrom: '2026-12-08', status: 'open' })
  })

  it('opening on a later day marks missed steps, drops what a missed hard deadline made pointless, and says so once', () => {
    const id = started()
    todayStore().actOnStep(id, 'upload-distrokid', { kind: 'done' })

    today = '2026-12-26'
    const opened = todayStore().openToday(id)!
    const again = todayStore().openToday(id)!

    expect(stepOf(opened, 'distrokid-deadline')?.status).toBe('missed')
    expect(stepOf(opened, 'upload-distrokid')?.status).toBe('done')
    expect(stepOf(opened, 'spotify-pitch-deadline')).toBeUndefined()
    expect(opened.lost.map((l) => [l.stepId, l.dropped])).toEqual([['distrokid-deadline', ['spotify-pitch-deadline']]])
    expect(again.lost).toEqual([])
    expect(todayStore().get(id)).toEqual({ release: opened.release, plan: opened.plan })
  })

  it('moving release day shifts every step and keeps done steps done', () => {
    const id = started()
    todayStore().actOnStep(id, 'finish-master', { kind: 'done' })

    const moved = todayStore().moveReleaseDay(id, '2027-01-29')

    expect(moved.release.releaseDay).toBe('2027-01-29')
    expect(moved.plan.releaseDay).toBe('2027-01-29')
    expect(stepOf(moved, 'finish-master')).toMatchObject({ status: 'done', dueDate: '2026-12-20' })
    expect(stepOf(moved, 'distrokid-deadline')).toMatchObject({ status: 'open', dueDate: '2027-01-08' })
    expect(todayStore().get(id)).toEqual({ release: moved.release, plan: moved.plan })
  })

  it('returns null for a release that does not exist', () => {
    expect(todayStore().openToday(42)).toBeNull()
  })
})
