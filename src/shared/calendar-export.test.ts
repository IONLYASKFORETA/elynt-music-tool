import { describe, expect, it } from 'vitest'
import { calendarFileName, planToIcs } from './calendar-export'
import { currentPlaybook } from './playbooks'
import { emptyProfile } from './profile'
import { buildPlan } from './release-plan'
import { applyStepAction } from './release-plan-actions'
import { DEFAULT_REMINDER_SETTINGS } from './reminders'

const plan = buildPlan(currentPlaybook(), emptyProfile(), { releaseDay: '2027-01-15' })
const release = { id: 7, trackTitle: 'Neon Rain, Pt. 2' }
const now = new Date('2026-11-16T12:00:00.000Z')

function ics(overrides: Partial<Parameters<typeof planToIcs>[0]> = {}) {
  return planToIcs({ release, plan, soundcloudPlan: 'artist-pro', settings: DEFAULT_REMINDER_SETTINGS, now, ...overrides })
}

/** The events of a calendar file, unfolded, as maps of property line to value. */
function events(text: string): string[][] {
  const lines = text.replace(/\r\n[ \t]/g, '').split('\r\n')
  const out: string[][] = []
  let current: string[] | null = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = []
    else if (line === 'END:VEVENT' && current) {
      out.push(current)
      current = null
    } else current?.push(line)
  }
  return out
}

const prop = (event: string[], name: string) => event.find((l) => l.startsWith(`${name}:`) || l.startsWith(`${name};`))

describe('the .ics export', () => {
  it('is a calendar file with CRLF lines no longer than 75 octets', () => {
    const text = ics()
    expect(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:')).toBe(true)
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true)
    for (const line of text.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
  })

  it('writes every dated step as an all-day event on its due day', () => {
    const all = events(ics())
    expect(all).toHaveLength(plan.steps.length)
    const upload = all.find((e) => prop(e, 'UID') === 'UID:elynt-release-7-distrokid-deadline@elynt-music-tool')
    expect(upload).toBeDefined()
    expect(prop(upload!, 'DTSTART')).toBe('DTSTART;VALUE=DATE:20261225')
    expect(prop(upload!, 'DTEND')).toBe('DTEND;VALUE=DATE:20261226')
    expect(prop(upload!, 'DTSTAMP')).toBe('DTSTAMP:20261116T120000Z')
  })

  it('marks hard deadlines, with alarms 3 days before and on the day at the morning time', () => {
    const all = events(ics())
    const deadlines = all.filter((e) => prop(e, 'SUMMARY')?.startsWith('SUMMARY:HARD DEADLINE: '))
    expect(deadlines.map((e) => prop(e, 'UID'))).toEqual([
      'UID:elynt-release-7-distrokid-deadline@elynt-music-tool',
      'UID:elynt-release-7-spotify-pitch-deadline@elynt-music-tool',
      'UID:elynt-release-7-soundcloud-boost-deadline@elynt-music-tool'
    ])
    const [first] = deadlines
    expect(prop(first!, 'PRIORITY')).toBe('PRIORITY:1')
    expect(prop(first!, 'CATEGORIES')).toBe('CATEGORIES:Hard deadline')
    // All-day events start at local midnight: 10:00 on the day, and 10:00 three days before.
    expect(first!.filter((l) => l.startsWith('TRIGGER'))).toEqual(['TRIGGER:-P2DT14H', 'TRIGGER:PT10H'])

    const ordinary = all.find((e) => prop(e, 'UID')?.includes('-daily-teasers@'))!
    expect(prop(ordinary, 'SUMMARY')?.startsWith('SUMMARY:HARD DEADLINE')).toBe(false)
    expect(ordinary.some((l) => l.startsWith('TRIGGER'))).toBe(false)
  })

  it('puts the alarms at a morning time the owner chose', () => {
    const settings = { ...DEFAULT_REMINDER_SETTINGS, morningTime: '12:30' }
    const [first] = events(ics({ settings })).filter((e) => prop(e, 'PRIORITY'))
    expect(first!.filter((l) => l.startsWith('TRIGGER'))).toEqual(['TRIGGER:-P2DT11H30M', 'TRIGGER:PT12H30M'])
  })

  it('adds a 00:01 alarm to the SoundCloud go-public step when the plan is not Artist Pro', () => {
    const goPublic = (soundcloudPlan: 'free' | 'artist-pro') =>
      events(ics({ soundcloudPlan })).find((e) => prop(e, 'UID')?.includes('-soundcloud-go-public@'))!
    expect(goPublic('free').filter((l) => l.startsWith('TRIGGER'))).toEqual(['TRIGGER:PT0H1M'])
    expect(goPublic('artist-pro').some((l) => l.startsWith('TRIGGER'))).toBe(false)
  })

  it('escapes text and names the track', () => {
    const text = ics()
    const [first] = events(text)
    expect(prop(first!, 'SUMMARY')).toMatch(/^SUMMARY:.+ \(Neon Rain\\, Pt\. 2\)$/)
    expect(text).toContain('X-WR-CALNAME:Neon Rain\\, Pt. 2 release plan')
  })

  it('marks done steps and cancels skipped ones, and follows moved steps', () => {
    let changed = applyStepAction(plan, 'distrokid-deadline', { kind: 'done' })
    changed = applyStepAction(changed, 'daily-teasers', { kind: 'skip' })
    changed = applyStepAction(changed, 'spotify-pitch-deadline', { kind: 'move', to: '2027-01-06' })
    const all = events(ics({ plan: changed }))
    const byStep = (id: string) => all.find((e) => prop(e, 'UID')?.includes(`-${id}@`))!
    expect(prop(byStep('distrokid-deadline'), 'SUMMARY')).toMatch(/^SUMMARY:Done: HARD DEADLINE: /)
    expect(byStep('distrokid-deadline').some((l) => l.startsWith('TRIGGER'))).toBe(false)
    expect(prop(byStep('daily-teasers'), 'STATUS')).toBe('STATUS:CANCELLED')
    expect(prop(byStep('spotify-pitch-deadline'), 'DTSTART')).toBe('DTSTART;VALUE=DATE:20270106')
  })

  it('suggests a file name from the track title', () => {
    expect(calendarFileName('Neon Rain: Pt/2')).toBe('Neon Rain Pt2 release plan.ics')
  })
})
