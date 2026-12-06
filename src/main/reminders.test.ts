import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Reminder } from '../shared/reminders'
import { openSuiteDatabase, type SuiteDatabase } from './db/database'
import { createProfileStore, type ProfileStore } from './profile'
import { createReleaseStore, type ReleaseStore } from './releases'
import { createReminderService } from './reminders'
import { createTrackLibrary } from './tracks'

let dir: string
let db: SuiteDatabase
let profile: ProfileStore
let releases: ReleaseStore
let clock: Date

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'elynt-reminders-'))
  db = openSuiteDatabase(join(dir, 'elynt.sqlite'))
  const tracks = createTrackLibrary(db)
  profile = createProfileStore(db)
  releases = createReleaseStore(db, { tracks, profile, now: () => clock })
  clock = new Date(2026, 10, 16, 12, 0)
  const track = tracks.addFromMixdown('D:\\Music\\Neon Rain.wav')
  releases.start({ trackId: track.id, releaseDay: '2027-01-15' })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function service(shown: Reminder[] = []) {
  return createReminderService(db, { releases, profile, now: () => clock, notify: (r) => shown.push(r) })
}

describe('the reminder service', () => {
  it('shows what is due on each tick and remembers it across restarts', () => {
    const shown: Reminder[] = []
    clock = new Date(2027, 0, 8, 10, 0) // Spotify pitch deadline day
    service(shown).tick()
    expect(shown.map((r) => r.kind)).toEqual(['morning-summary', 'deadline-today'])

    service(shown).tick()
    clock = new Date(2027, 0, 8, 16, 0)
    service(shown).tick()
    expect(shown).toHaveLength(2)
  })

  it('reads the SoundCloud plan from the artist profile for the 00:01 ping', () => {
    const shown: Reminder[] = []
    clock = new Date(2027, 0, 15, 0, 1)
    profile.save({ ...profile.get(), setupCheck: { ...profile.get().setupCheck, soundcloudPlan: 'artist-pro' } })
    service(shown).tick()
    expect(shown).toEqual([])

    profile.save({ ...profile.get(), setupCheck: { ...profile.get().setupCheck, soundcloudPlan: 'free' } })
    service(shown).tick()
    expect(shown.map((r) => r.kind)).toEqual(['soundcloud-go-public'])
  })

  it('saves the morning time and quiet hours, and refuses a bad time', () => {
    expect(service().settings()).toEqual({ morningTime: '10:00', quietFrom: '23:00', quietTo: '09:00' })
    service().saveSettings({ morningTime: '11:15', quietFrom: '22:00', quietTo: '08:00' })
    expect(service().settings()).toEqual({ morningTime: '11:15', quietFrom: '22:00', quietTo: '08:00' })
    expect(() => service().saveSettings({ morningTime: 'noon', quietFrom: '22:00', quietTo: '08:00' })).toThrow(/time/)

    const shown: Reminder[] = []
    clock = new Date(2027, 0, 8, 11, 14)
    service(shown).tick()
    expect(shown).toEqual([])
    clock = new Date(2027, 0, 8, 11, 15)
    service(shown).tick()
    expect(shown.length).toBeGreaterThan(0)
  })

  it('exports a release plan as a calendar file', () => {
    const [release] = releases.list()
    const file = service().calendar(release!.id)
    expect(file.fileName).toBe('Neon Rain release plan.ics')
    expect(file.text).toContain('BEGIN:VCALENDAR')
    expect(file.text).toContain('UID:elynt-release-1-spotify-pitch-deadline@elynt-music-tool')
    expect(() => service().calendar(999)).toThrow(/No release/)
  })
})
