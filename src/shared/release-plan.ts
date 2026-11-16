import { PHASES, type PhaseId, type Playbook, type PlaybookStep } from './playbook'
import type { ArtistProfile } from './profile'

/**
 * The plan engine (see #45): pure, no I/O. Turns the playbook, the artist profile and a release
 * into a dated release plan. All dates are calendar days (YYYY-MM-DD), counted from release day.
 */

/** What the owner picks when starting a release. */
export interface NewRelease {
  /** YYYY-MM-DD; a Friday in a normal release. */
  releaseDay: string
  /**
   * The day the plan is built, YYYY-MM-DD. Turns on the Friday and short-notice checks; without
   * it the plan is built as if there were time for everything.
   */
  today?: string
  /** At short notice, build the compressed plan the owner agreed to. Ignored with enough notice. */
  compress?: boolean
}

export type PlanStepStatus = 'open' | 'done' | 'skipped' | 'missed'

/** One dated step of a release plan, with the playbook step it came from. */
export interface PlanStep {
  /** The playbook step id. */
  stepId: string
  /** Days from release day: −28 is four weeks before. */
  offset: number
  /** YYYY-MM-DD. */
  dueDate: string
  phase: PhaseId
  hardDeadline: boolean
  status: PlanStepStatus
  /** The due date before the owner moved the step; null if never moved. */
  movedFrom: string | null
  /** The fixed What/Why/How, tag, lane and so on, from the playbook version that built the plan. */
  step: PlaybookStep
}

export interface ReleasePlan {
  releaseDay: string
  playbookVersion: number
  /** In date order; steps on the same day keep playbook order. */
  steps: PlanStep[]
  /** Release-day rules the chosen day breaks, worked out on the day the plan was built. */
  warnings: PlanWarning[]
  /** True when the plan was built at short notice without the pitch-dependent steps. */
  compressed: boolean
}

export function buildPlan(playbook: Playbook, _profile: ArtistProfile, release: NewRelease): ReleasePlan {
  const { releaseDay, today } = release
  const warnings = today ? checkReleaseDay(releaseDay, today) : []
  const compressed = Boolean(today && release.compress && isShortNotice(releaseDay, today))

  let steps = playbook.steps.map((step) => planStep(step, releaseDay))
  if (compressed && today) steps = compress(steps, playbook, releaseDay, today)
  // Array sort is stable, so steps on the same day keep playbook order.
  steps.sort((a, b) => a.offset - b.offset)
  return { releaseDay, playbookVersion: playbook.version, steps, warnings, compressed }
}

/**
 * The short-notice rule: the Spotify pitch (any step that drafts one), hard deadlines already
 * passed, and every step that depends on one of those are dropped. Steps still possible but
 * already overdue are pulled to today.
 */
function compress(steps: PlanStep[], playbook: Playbook, releaseDay: string, today: string): PlanStep[] {
  const lost = new Set(
    steps
      .filter((s) => s.step.draftKinds.includes('spotify-pitch') || (s.hardDeadline && s.dueDate < today))
      .map((s) => s.stepId)
  )
  for (let grew = true; grew; ) {
    grew = false
    for (const s of playbook.steps) {
      if (!lost.has(s.id) && s.dependsOn.some((d) => lost.has(d))) {
        lost.add(s.id)
        grew = true
      }
    }
  }
  const todayOffset = daysBetween(releaseDay, today)
  return steps
    .filter((s) => !lost.has(s.stepId))
    .map((s) => (s.dueDate < today ? { ...s, offset: todayOffset, dueDate: today } : s))
}

function planStep(step: PlaybookStep, releaseDay: string): PlanStep {
  const offset = step.when.offset
  return {
    stepId: step.id,
    offset,
    dueDate: addDays(releaseDay, offset),
    phase: step.phase,
    hardDeadline: step.hardDeadline,
    status: 'open',
    movedFrom: null,
    step
  }
}

export interface PhaseGroup {
  phase: PhaseId
  name: string
  /** First and last day of the phase, YYYY-MM-DD. */
  from: string
  to: string
  steps: PlanStep[]
}

/** The plan as the Timeline shows it: all five phases in order, each with its steps (maybe none). */
export function stepsByPhase(plan: ReleasePlan): PhaseGroup[] {
  return PHASES.map((p) => ({
    phase: p.id,
    name: p.name,
    from: addDays(plan.releaseDay, p.from),
    to: addDays(plan.releaseDay, p.to),
    steps: plan.steps.filter((s) => s.phase === p.id)
  }))
}

// ---------------------------------------------------------------- Release-day rules (#62)

/** The Spotify pitch needs the upload done by R−21, so a release day needs this many days' notice. */
export const MIN_NOTICE_DAYS = 21

/** A reason the chosen release day loses reach, with the day the app suggests instead. */
export interface PlanWarning {
  kind: 'not-friday' | 'short-notice'
  message: string
  /** YYYY-MM-DD; a Friday. */
  suggestedDay: string
}

/**
 * The Friday and short-notice rules for a release day picked on `today`. Never blocks a release:
 * an empty list means the day is fine. A Friday suggested for a day with enough notice keeps that
 * notice; at short notice the second warning offers the first Friday that still gets the pitch.
 */
export function checkReleaseDay(releaseDay: string, today: string): PlanWarning[] {
  const warnings: PlanWarning[] = []
  const daysAway = daysBetween(today, releaseDay)
  const firstFriday = firstWorkingFriday(today)
  const shortNotice = daysAway < MIN_NOTICE_DAYS

  if (!isFriday(releaseDay)) {
    const nearest = nearestFriday(releaseDay)
    const suggestedDay = !shortNotice && nearest < firstFriday ? firstFriday : nearest
    warnings.push({
      kind: 'not-friday',
      suggestedDay,
      message: `${weekdayName(releaseDay)} isn’t a Friday. New music comes out worldwide on Fridays, and Release Radar updates that day, so a Friday gets the most reach.`
    })
  }
  if (shortNotice) {
    warnings.push({
      kind: 'short-notice',
      suggestedDay: firstFriday,
      message: `Release day is only ${daysAway} ${daysAway === 1 ? 'day' : 'days'} away. The Spotify editorial pitch needs the upload done ${MIN_NOTICE_DAYS} days before release, so it is lost. You can pick the first Friday that still works, or go ahead with a compressed plan without the pitch.`
    })
  }
  return warnings
}

/** True when release day is under 21 days after `today`: the Spotify pitch is lost. */
export function isShortNotice(releaseDay: string, today: string): boolean {
  return daysBetween(today, releaseDay) < MIN_NOTICE_DAYS
}

/** The first Friday at least 21 days after `today`. */
export function firstWorkingFriday(today: string): string {
  const earliest = addDays(today, MIN_NOTICE_DAYS)
  return addDays(earliest, (5 - weekday(earliest) + 7) % 7)
}

/** The Friday closest to a day (at most three days away). */
export function nearestFriday(date: string): string {
  const back = (weekday(date) - 5 + 7) % 7
  return back <= 3 ? addDays(date, -back) : addDays(date, 7 - back)
}

export function isFriday(date: string): boolean {
  return weekday(date) === 5
}

/** Days from `from` to `to`: positive when `to` is later. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** The calendar day a moment falls on where the app runs, in YYYY-MM-DD. */
export function localDay(moment: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`
}

/** 0 for Sunday to 6 for Saturday. */
function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

function weekdayName(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' })
}

/** True for a real YYYY-MM-DD day (not 2027-02-30). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value)
}

/** A calendar date plus some days, in YYYY-MM-DD. Works in UTC so time zones never shift a day. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
