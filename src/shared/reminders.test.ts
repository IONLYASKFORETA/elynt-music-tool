import { describe, expect, it } from 'vitest'
import { currentPlaybook } from './playbooks'
import { emptyProfile, type SoundCloudPlanId } from './profile'
import { buildPlan, type ReleasePlan } from './release-plan'
import { applyStepAction } from './release-plan-actions'
import {
  DEFAULT_REMINDER_SETTINGS,
  dueReminders,
  isQuietTime,
  parseReminderSettings,
  type ReminderRelease,
  type ReminderSettings
} from './reminders'

// Release day Friday 15 Jan 2027. The playbook's hard deadlines: R−21 upload (Fri 25 Dec 2026),
// R−7 Spotify pitch (Fri 8 Jan 2027), R+14 SoundCloud amplification (Fri 29 Jan 2027).
const RELEASE_DAY = '2027-01-15'

function release(id = 1, plan: ReleasePlan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: RELEASE_DAY })): ReminderRelease {
  return { release: { id, trackTitle: `Track ${id}`, status: 'active' }, plan }
}

/** A local wall-clock time, the way the owner's PC reads it. */
function at(day: string, time: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [hh, mm] = time.split(':').map(Number) as [number, number]
  return new Date(y, m - 1, d, hh, mm)
}

function due(
  now: Date,
  {
    releases = [release()],
    soundcloudPlan = 'artist-pro' as SoundCloudPlanId | null,
    settings = DEFAULT_REMINDER_SETTINGS as ReminderSettings,
    sent = new Set<string>()
  } = {}
) {
  return dueReminders({ releases, soundcloudPlan, settings, sent }, now)
}

const kinds = (now: Date, opts?: Parameters<typeof due>[1]) => due(now, opts).map((r) => r.kind)

describe('the morning summary', () => {
  it('fires at the chosen time and lists the steps due today', () => {
    // R−7, Fri 8 Jan: the Spotify pitch deadline day.
    expect(kinds(at('2027-01-08', '09:59'))).toEqual([])
    const [summary] = due(at('2027-01-08', '10:00')).filter((r) => r.kind === 'morning-summary')
    const plan = release().plan
    const todays = plan.steps.filter((s) => s.dueDate === '2027-01-08')
    expect(todays.length).toBeGreaterThan(0)
    for (const s of todays) expect(summary?.body).toContain(s.step.title)
    expect(summary?.key).toBe('morning-summary:2027-01-08')
  })

  it('fires at a time the owner picks instead of 10:00', () => {
    const settings = { ...DEFAULT_REMINDER_SETTINGS, morningTime: '12:30' }
    expect(kinds(at('2027-01-08', '12:29'), { settings })).toEqual([])
    expect(kinds(at('2027-01-08', '12:30'), { settings })).toContain('morning-summary')
  })

  it('is sent once a day', () => {
    const [summary] = due(at('2027-01-08', '10:00'))
    expect(summary?.body).toMatch(/overdue/) // nothing was ticked off in this plan
    const sent = new Set(due(at('2027-01-08', '10:00')).map((r) => r.key))
    expect(due(at('2027-01-08', '10:01'), { sent })).toEqual([])
    expect(kinds(at('2027-01-12', '10:00'), { sent })).toContain('morning-summary')
  })

  it('catches up later the same day when the PC was off at the chosen time, but not the next day', () => {
    expect(kinds(at('2027-01-08', '15:00'))).toContain('morning-summary')
  })

  it("stays quiet when every step due today is done, even with overdue steps", () => {
    const plan = release().plan
    const done = plan.steps
      .filter((s) => s.dueDate === '2027-01-08')
      .reduce((p, s) => applyStepAction(p, s.stepId, { kind: 'done' }), plan)
    expect(kinds(at('2027-01-08', '10:00'), { releases: [release(1, done)] })).not.toContain('morning-summary')
  })

  it('names the track when more than one release is running', () => {
    const second = release(2, buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: RELEASE_DAY }))
    const [summary] = due(at('2027-01-08', '10:00'), { releases: [release(1), second] }).filter(
      (r) => r.kind === 'morning-summary'
    )
    expect(summary?.body).toContain('Track 1')
    expect(summary?.body).toContain('Track 2')
  })

  it('ignores closed releases', () => {
    const closed = { ...release(), release: { id: 1, trackTitle: 'Old', status: 'closed' as const } }
    expect(due(at('2027-01-08', '10:00'), { releases: [closed] })).toEqual([])
  })
})

describe('hard-deadline notices', () => {
  it('fire 3 days before and on the day of each open hard deadline', () => {
    // Spotify pitch deadline Fri 8 Jan: 3 days before is Tue 5 Jan.
    const before = due(at('2027-01-05', '10:00')).filter((r) => r.kind === 'deadline-soon')
    expect(before.map((r) => r.key)).toEqual(['deadline-soon:1:spotify-pitch-deadline:2027-01-08'])
    expect(before[0]?.title).toMatch(/3 days/)

    const onDay = due(at('2027-01-08', '10:00')).filter((r) => r.kind === 'deadline-today')
    expect(onDay.map((r) => r.key)).toEqual(['deadline-today:1:spotify-pitch-deadline:2027-01-08'])

    expect(due(at('2027-01-06', '10:00')).filter((r) => r.kind.startsWith('deadline'))).toEqual([])
  })

  it('are not sent for a deadline already done', () => {
    const plan = applyStepAction(release().plan, 'spotify-pitch-deadline', { kind: 'done' })
    expect(kinds(at('2027-01-08', '10:00'), { releases: [release(1, plan)] })).not.toContain('deadline-today')
  })

  it('follow a deadline the owner moved', () => {
    const plan = applyStepAction(release().plan, 'spotify-pitch-deadline', { kind: 'move', to: '2027-01-07' })
    expect(kinds(at('2027-01-07', '10:00'), { releases: [release(1, plan)] })).toContain('deadline-today')
  })
})

describe('quiet hours', () => {
  it('are 23:00 to 09:00 by default, across midnight', () => {
    expect(isQuietTime('22:59', DEFAULT_REMINDER_SETTINGS)).toBe(false)
    expect(isQuietTime('23:00', DEFAULT_REMINDER_SETTINGS)).toBe(true)
    expect(isQuietTime('03:00', DEFAULT_REMINDER_SETTINGS)).toBe(true)
    expect(isQuietTime('08:59', DEFAULT_REMINDER_SETTINGS)).toBe(true)
    expect(isQuietTime('09:00', DEFAULT_REMINDER_SETTINGS)).toBe(false)
  })

  it('hold a morning time inside them until they end', () => {
    const settings = { ...DEFAULT_REMINDER_SETTINGS, morningTime: '07:00' }
    expect(kinds(at('2027-01-08', '07:00'), { settings })).toEqual([])
    expect(kinds(at('2027-01-08', '09:00'), { settings })).toEqual(['morning-summary', 'deadline-today'])
  })

  it("drop a catch-up that would land in them; it's a new day by the time they end", () => {
    expect(kinds(at('2027-01-08', '23:30'))).toEqual([])
  })

  it('can be moved by the owner', () => {
    const settings = { morningTime: '10:00', quietFrom: '22:00', quietTo: '11:00' }
    expect(kinds(at('2027-01-08', '10:00'), { settings })).toEqual([])
    expect(kinds(at('2027-01-08', '11:00'), { settings })).toContain('morning-summary')
  })
})

describe('the 00:01 SoundCloud ping on release day', () => {
  const ping = (now: Date, soundcloudPlan: SoundCloudPlanId | null, releases = [release()]) =>
    due(now, { soundcloudPlan, releases }).filter((r) => r.kind === 'soundcloud-go-public')

  it('fires at 00:01 inside quiet hours when the profile is not on Artist Pro', () => {
    expect(ping(at(RELEASE_DAY, '00:00'), 'free')).toEqual([])
    const [p] = ping(at(RELEASE_DAY, '00:01'), 'free')
    expect(p?.key).toBe(`soundcloud-go-public:1:${RELEASE_DAY}`)
    expect(p?.body).toMatch(/public/i)
    expect(ping(at(RELEASE_DAY, '00:01'), 'artist')).toHaveLength(1)
  })

  it('fires when the SoundCloud plan has not been answered yet', () => {
    expect(ping(at(RELEASE_DAY, '00:01'), null)).toHaveLength(1)
  })

  it("doesn't fire on Artist Pro, where the release is scheduled", () => {
    expect(ping(at(RELEASE_DAY, '00:01'), 'artist-pro')).toEqual([])
  })

  it("doesn't fire when the go-public step is done or not in the plan", () => {
    const plan = release().plan
    const done = applyStepAction(plan, 'soundcloud-go-public', { kind: 'done' })
    expect(ping(at(RELEASE_DAY, '00:01'), 'free', [release(1, done)])).toEqual([])
    const noSoundCloud = { ...plan, steps: plan.steps.filter((s) => s.stepId !== 'soundcloud-go-public') }
    expect(ping(at(RELEASE_DAY, '00:01'), 'free', [release(1, noSoundCloud)])).toEqual([])
  })

  it('is the only thing that breaks quiet hours', () => {
    expect(kinds(at(RELEASE_DAY, '00:01'), { soundcloudPlan: 'free' })).toEqual(['soundcloud-go-public'])
  })
})

describe('reminder settings from the window', () => {
  it('keeps valid HH:MM times and falls back to the defaults otherwise', () => {
    expect(parseReminderSettings({ morningTime: '8:5', quietFrom: '22:00', quietTo: 'soon' })).toEqual({
      morningTime: '10:00',
      quietFrom: '22:00',
      quietTo: '09:00'
    })
    expect(parseReminderSettings({ morningTime: '07:45' }).morningTime).toBe('07:45')
    expect(() => parseReminderSettings({ morningTime: '24:00' }, { strict: true })).toThrow(/time/)
  })
})
