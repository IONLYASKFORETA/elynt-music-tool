import type { CheckIn, CheckInAnalysis, CheckInKind, ProposalDecision } from './check-in'
import type { BenchConfig, BenchReport, FileCheck } from './bench'
import type { SafeZones } from './formats'
import type { ExportFormatId, ExportJob, ExportRequest, ExportResult } from './export'
import type { ExportPresets } from './export-presets'
import type { ExportQueueRequest, QueuedExport } from './export-queue'
import type { TrackAnalysis, TrackAnalysisState } from './analysis'
import type { AudioProbe, HelperStatus } from './helper'
import type { KeyName, KeyStatus, KeyTestResult } from './keys'
import type { BackupStatus } from './backup'
import type { LiveSet } from './live-set'
import type { MixRun } from './mix-analysis'
import type { AbSide, AbSources } from './ab-player'
import type { MixProject, MixProjectChangeEvent } from './mix-project'
import type { CoverArt, MediaItem } from './media'
import type { MixSetup } from './mix-setup'
import type { ArtistProfile } from './profile'
import type { ClipRequestInput, PromoClipsState } from './promo-clips'
import type { Release, ReleaseCost, ReleaseToday, ReleaseWithPlan, StartRelease } from './release'
import type { Cadence } from './release-plan'
import type { StepAction } from './release-plan-actions'
import type { Draft, StepDrafts } from './drafts'
import type { DraftKind } from './playbook'
import type { ReminderSettings } from './reminders'
import type { SplitJob, Stem } from './stems'
import type { SubjectImage, SubjectImageRequest, SubjectJob } from './subject-images'
import type { Track } from './track'
import type { VisionNoteRequest, VisionNoteResult } from './vision-note'
import type { HistoryState, Preset, PresetLevel, Snapshot, VisionKey } from './vision-history'
import type { RecordedChoice, VisionChoice } from './vision-choices'
import type { Series } from './series'
import type { TasteEdits, TasteProfile } from './taste-profile'
import type { VisionFlowRequest, VisionFlowResult, VisionRemixRequest, VisionRemixResult, VisionSet, WorkingVision } from './visions'

/** What the preload script exposes to the UI as `window.elynt`. */
export interface ElyntApi {
  tracks: {
    list(): Promise<Track[]>
    /** Opens a file picker for a mixdown and adds its track. Resolves to null if the owner cancels. */
    addFromPickedMixdown(): Promise<Track | null>
    /** The bytes of a track's mixdown file, for the Visualizer to decode and play. */
    readMixdown(trackId: number): Promise<Uint8Array>
    /** Gives a track the owner's title (the "What I heard" check). Rejects an empty title. */
    rename(trackId: number, title: string): Promise<Track>
  }
  /**
   * A track's stems: all the owner's own, or all AI-split by the helper. Own stems always win.
   * Each stem's `source` says which; the Mix & Master Assistant only uses 'own'.
   */
  stems: {
    list(trackId: number): Promise<Stem[]>
    /** Opens a multi-file picker; the picked stems replace any split set. Null if cancelled. */
    attachPicked(trackId: number): Promise<Stem[] | null>
    removeOwn(stemId: number): Promise<void>
    /** The bytes of one of a track's stems, for the Visualizer to decode and react to. */
    read(trackId: number, stemId: number): Promise<Uint8Array>
    /** Splits the mixdown in the helper if the track has no stems yet. Resolves when done. */
    split(trackId: number): Promise<Stem[]>
    /** Splits running or failed right now. */
    jobs(): Promise<SplitJob[]>
    /** Calls back as a split starts, reports progress, finishes ('done') or fails. Returns a function that stops listening. */
    onJob(listener: (job: SplitJob | { trackId: number; state: 'done' }) => void): () => void
  }
  /** API keys live in the Windows credential vault. The UI can save and remove them but never read them back. */
  keys: {
    status(): Promise<KeyStatus>
    save(name: KeyName, value: string): Promise<KeyStatus>
    remove(name: KeyName): Promise<KeyStatus>
    /** Makes one tiny Claude call with the saved Anthropic key. */
    testAnthropic(): Promise<KeyTestResult>
  }
  backup: {
    status(): Promise<BackupStatus>
    /** Opens a folder picker; the folder is remembered and backed up to straight away. Null if cancelled. */
    chooseFolder(): Promise<BackupStatus | null>
    /** Opens a save dialog and writes the whole database to one file. Resolves to its path, or null if cancelled. */
    exportEverything(): Promise<string | null>
  }
  /** The suite's one artist profile, read by every tool. */
  profile: {
    get(): Promise<ArtistProfile>
    /** Saves the whole profile, half-filled or not. Rejects values the suite doesn't know. */
    save(profile: ArtistProfile): Promise<ArtistProfile>
  }
  /** Release Assistant: releases and their dated plans, built from the playbook. */
  releases: {
    /** Every release, newest first. */
    list(): Promise<Release[]>
    /** A release and its plan. Null if there is no such release. */
    get(releaseId: number): Promise<ReleaseWithPlan | null>
    /** Builds the plan from the newest playbook and saves it. Rejects an unknown track or a bad date. */
    start(input: StartRelease): Promise<ReleaseWithPlan>
    /** Sets the posting cadence and rebuilds the posting days from today on. */
    setCadence(releaseId: number, cadence: Cadence): Promise<ReleaseWithPlan>
    /** The release brought up to today: passed steps marked missed, with anything a missed hard deadline lost. */
    openToday(releaseId: number): Promise<ReleaseToday | null>
    /** Done, skip, move or reopen one step. Warnings for hard deadlines are the window's job (stepActionWarning). */
    actOnStep(releaseId: number, stepId: string, action: StepAction): Promise<ReleaseToday>
    /** Moves release day; every step shifts and done steps stay done. */
    moveReleaseDay(releaseId: number, newDay: string): Promise<ReleaseToday>
    /** The running Claude API cost of every release, newest first, for Settings. */
    costs(): Promise<ReleaseCost[]>
  }
  /** Release Assistant promo clips (R11): clip requests to the export queue and the video on each posting step. */
  promoClips: {
    /** Suggested moments, the latest request and its renders, and the video on every posting and Canvas step. */
    state(releaseId: number): Promise<PromoClipsState>
    /** Sends a clip request to the Visualizer's export queue. Rejects, explaining, when the track has no vision yet. */
    request(releaseId: number, input: ClipRequestInput): Promise<PromoClipsState>
    /** Asks the owner for a video file of their own and puts it on the step. Null if they cancel. */
    attachOwn(releaseId: number, stepId: string): Promise<PromoClipsState | null>
    detachOwn(releaseId: number, stepId: string): Promise<PromoClipsState>
    /** Shows a video the owner attached to one of this release's steps in its folder. */
    revealOwn(releaseId: number, stepId: string): Promise<void>
  }
  /** Release Assistant drafts (R5): written by Claude on the step that uses them, when it is first opened. */
  drafts: {
    /** A step's drafts and tailored coaching, writing any that are missing. Offline, `problem` says so. */
    openStep(releaseId: number, stepId: string): Promise<StepDrafts>
    regenerate(releaseId: number, stepId: string, kind: DraftKind): Promise<StepDrafts>
    /** Rewrites one draft following a note such as "shorter" or "more hype". */
    tweak(releaseId: number, stepId: string, draftId: number, note: string): Promise<StepDrafts>
    /** Saves the owner's own text; the rule check's breaks come back as warnings. */
    edit(draftId: number, text: string): Promise<Draft>
    /** Marks a draft used, when the owner copies it. Ticking a step marks its drafts used too. */
    markUsed(draftId: number): Promise<Draft>
  }
  /** Release Assistant reminders (R10): the tray's morning time and quiet hours, and the .ics export. */
  reminders: {
    settings(): Promise<ReminderSettings>
    /** Saves the morning time and quiet hours (HH:MM). Rejects a time that isn't one. */
    saveSettings(settings: ReminderSettings): Promise<ReminderSettings>
    /** Opens a save dialog and writes the release plan as an .ics file. Resolves to its path, or null if cancelled. */
    exportCalendar(releaseId: number): Promise<string | null>
  }
  /** Release Assistant check-ins: the release-day baseline, R+7 and R+28. */
  checkIns: {
    /** A release's saved check-ins, in plan order. */
    list(releaseId: number): Promise<CheckIn[]>
    /**
     * Saves a check-in form (blank fields are fine) and returns it with its derived numbers and
     * comparison. Numbers may come as typed text ("1,200"). Follower counts and monthly listeners also update the artist profile.
     */
    save(releaseId: number, kind: CheckInKind, numbers: Record<string, number | string | null>): Promise<CheckIn>
    /**
     * Has Claude (strongest tier) propose changes to the rest of the plan from the saved R+7
     * check-in. Pending proposals are replaced; decided ones stay. Needs internet: `problem` says so.
     */
    propose(releaseId: number): Promise<CheckInAnalysis>
    /** Accepts (changes the plan) or rejects (changes nothing) one R+7 proposal; the choice is saved. */
    decide(releaseId: number, proposalId: string, decision: ProposalDecision): Promise<{ checkIn: CheckIn; release: ReleaseToday }>
    /** Writes the R+28 retrospective, saves it on the release and closes the release. Needs internet. */
    retrospect(releaseId: number): Promise<CheckInAnalysis>
  }
  /** Video export. The window renders frames; the main process owns FFmpeg and the file. */
  exports: {
    /** Opens a save dialog for the video. Resolves to the path, or null if cancelled. */
    chooseOutput(trackTitle: string, format: ExportFormatId): Promise<string | null>
    start(request: ExportRequest): Promise<ExportJob>
    /** One RGBA frame, top row first. Resolves once FFmpeg has taken it. */
    writeFrame(jobId: string, frame: Uint8Array): Promise<void>
    finish(jobId: string): Promise<ExportResult>
    cancel(jobId: string): Promise<void>
    /** Shows a finished video in Explorer. */
    reveal(path: string): Promise<void>
  }
  /**
   * The export queue (V17): renders waiting their turn, run one at a time in the background by
   * the window. Every tool adds renders through `add` with one request type (the Release
   * Assistant's clip requests too). Finished videos stay attached to their track.
   */
  exportQueue: {
    /** The export presets as data: the owner's export-presets.json beside the database, else the shipped ones. */
    presets(): Promise<ExportPresets>
    /** Plans and queues every render, or none: rejects with a reason the UI can show. */
    add(request: ExportQueueRequest): Promise<QueuedExport[]>
    list(filter?: { trackId?: number; batch?: string }): Promise<QueuedExport[]>
    /** A track's finished videos, newest first. */
    files(trackId: number): Promise<QueuedExport[]>
    cancel(id: number): Promise<QueuedExport>
    retry(id: number): Promise<QueuedExport>
    /** For the window's runner: starts the oldest waiting render, or null. */
    claimNext(): Promise<QueuedExport | null>
    progress(id: number, framesDone: number): Promise<void>
    /** The render's file is finished; it is attached to the track. */
    complete(id: number): Promise<void>
    fail(id: number, message: string): Promise<void>
    /** Shows a finished video from the queue in Explorer. */
    reveal(id: number): Promise<void>
    /** Calls back whenever a render is queued, moves on or reports progress. Returns a function that stops listening. */
    onChange(listener: (item: QueuedExport) => void): () => void
  }
  visualizer: {
    /** The safe zones per format (V16): the owner's safe-zones.json beside the database, else the shipped margins. Read fresh each call. */
    safeZones(): Promise<SafeZones>
    /** Sends a note from the editor's note box (V14) to Claude; resolves to its unchecked change set or a message. */
    askNote(request: VisionNoteRequest): Promise<VisionNoteResult>
  }
  /** The export benchmark: only active when the app was started with --bench-export. */
  bench: {
    config(): Promise<BenchConfig | null>
    /** Reads an exported file back and compares its frame n with each RGBA render given. */
    checkFile(path: string, frame: number, renders: Uint8Array[], width: number, height: number): Promise<FileCheck>
    report(report: BenchReport): Promise<void>
  }
  /** Mix & Master per-track setup: subgenre, loudness target and reference tracks. */
  mixSetup: {
    /** Null if the track was never set up. */
    get(trackId: number): Promise<MixSetup | null>
    /** Saves the whole setup. Rejects unknown values, missing files and more than 3 references. */
    save(setup: MixSetup): Promise<MixSetup>
    /** Opens a file picker for reference tracks. Resolves to the picked paths, empty if cancelled. */
    pickReferenceTracks(): Promise<string[]>
    /** The path on disk of a file dropped onto the window. */
    pathForDroppedFile(file: File): string
  }
  /** The Live Set reader (M1). */
  liveSet: {
    /** Opens a file picker for an .als and reads it in the helper. Null if cancelled. */
    pickAndRead(): Promise<LiveSet | null>
  }
  /** The track's project folder (M2): the newest Live Set in it and the bounces in `Elynt Bounces`. */
  mixProject: {
    /** Looks at the track's project folder as it is now, and watches it. Null before a folder is picked. */
    open(trackId: number): Promise<MixProject | null>
    /** Opens a folder picker, saves the folder against the track and opens it. Null if cancelled. */
    pickFolder(trackId: number): Promise<MixProject | null>
    /** A newer .als or new bounces landed in a watched project folder. Returns an unsubscribe function. */
    onChange(listener: (event: MixProjectChangeEvent) => void): () => void
  }
  /** Analyze (M4): measures the newest mixdown and runs the checks (headroom first). */
  mixAnalysis: {
    /** Runs one Analyze and saves it. Rejects with the reason when the project isn't ready. */
    run(trackId: number): Promise<MixRun>
    /** The newest run, or null before the first Analyze. */
    latest(trackId: number): Promise<MixRun | null>
  }
  /** The A/B player (M11): the newest mixdown against a reference track, loudness-matched, with section jumps. */
  mixPlayer: {
    /** What there is to play and how loud each side measured in the latest Analyze. */
    sources(trackId: number): Promise<AbSources>
    /** The newest mixdown's bytes, or a setup reference's by its index. */
    read(trackId: number, side: AbSide): Promise<Uint8Array>
    /** Marks where a reference track's drop starts (seconds); null clears it so the player detects one. */
    markDrop(trackId: number, referenceIndex: number, start: number | null): Promise<void>
  }
  /** Track analysis (V1): tempo, beats, sections, energy and mood, saved on the track. */
  analysis: {
    /** Null until the track has been queued for analysis. */
    get(trackId: number): Promise<TrackAnalysisState | null>
    /** Queues the track to be analysed again. */
    rerun(trackId: number): Promise<TrackAnalysisState>
    /** Saves the owner's corrections from the "What I heard" check over the heard analysis. */
    saveCorrection(trackId: number, analysis: TrackAnalysis): Promise<TrackAnalysisState>
    /** The owner skipped the "What I heard" check. */
    skipCheck(trackId: number): Promise<TrackAnalysisState>
    /** Calls back whenever any track's analysis changes. Returns a function that stops listening. */
    onChange(listener: (state: TrackAnalysisState) => void): () => void
  }
  /**
   * The vision flow (V10): Claude writes three visions from the analysis, the brief and the tap
   * answers. The working vision is what the scene editor shows and saves.
   */
  visions: {
    /** The newest three visions for a track, or null if the flow never ran. */
    latest(trackId: number): Promise<VisionSet | null>
    /** Asks Claude for three visions and saves them. Rejects with a message the UI can show. */
    generate(request: VisionFlowRequest): Promise<VisionFlowResult>
    getWorking(trackId: number): Promise<WorkingVision | null>
    saveWorking(trackId: number, vision: unknown, from: WorkingVision['from']): Promise<WorkingVision>
    /** Everything the Visualizer has spent on Claude and Gemini calls for this track, in US dollars. */
    trackCost(trackId: number): Promise<number>
    /** A remix by note (V11): a fresh take on the picked vision from Claude. Recorded for the taste profile. */
    remix(request: VisionRemixRequest): Promise<VisionRemixResult>
    /** Keeps a pick, borrow or override (V11) for the taste profile (V19). */
    recordChoice(trackId: number, choice: VisionChoice): Promise<RecordedChoice>
    /** Every recorded choice, oldest first; one track's when given. */
    choices(trackId?: number): Promise<RecordedChoice[]>
  }
  /**
   * Memory across tracks (V19): the taste profile learned from picks, remixes and overrides, which
   * Aden can read and edit, and series of tracks whose visions share a family look.
   */
  taste: {
    get(): Promise<TasteProfile>
    /** Replaces Aden's edits: his own words and the learned lines he hid. */
    edit(edits: TasteEdits): Promise<TasteProfile>
  }
  series: {
    list(): Promise<Series[]>
    create(name: string): Promise<Series>
    rename(id: number, name: string): Promise<Series>
    remove(id: number): Promise<void>
    /** Puts a track in a series, or in none with null. */
    assign(trackId: number, seriesId: number | null): Promise<void>
  }
  /**
   * Subject images (V9): options for a track's Subject layers, made ahead of time by the helper's
   * local image model. Show one with mediaUrl(image.path) from shared/subject-images.
   */
  subjectImages: {
    list(trackId: number): Promise<SubjectImage[]>
    /** Generates `count` options of one motif, one after another. Resolves to the new ones. */
    generate(trackId: number, request: SubjectImageRequest, count: number): Promise<SubjectImage[]>
    /** A new option from the same prompt with a fresh seed. */
    regenerate(imageId: number): Promise<SubjectImage>
    /** Drops an option and deletes its file. */
    remove(imageId: number): Promise<void>
    jobs(): Promise<SubjectJob[]>
    /** Calls back as a generation starts, reports progress, finishes ('done') or fails. */
    onJob(listener: (job: SubjectJob | { trackId: number; state: 'done' }) => void): () => void
  }
  /**
   * Visualizer undo and redo over a vision's whole state, without limit, kept across restarts;
   * named snapshots of it. Restoring a snapshot is an edit, so it can be undone too.
   */
  visionHistory: {
    current(key: VisionKey): Promise<HistoryState>
    record(key: VisionKey, vision: unknown): Promise<HistoryState>
    undo(key: VisionKey): Promise<HistoryState>
    redo(key: VisionKey): Promise<HistoryState>
    saveSnapshot(key: VisionKey, name: string): Promise<Snapshot>
    listSnapshots(key: VisionKey): Promise<Snapshot[]>
    restoreSnapshot(id: number): Promise<HistoryState>
    deleteSnapshot(id: number): Promise<void>
  }
  /** The owner's presets: a layer, a scene or a whole vision, for any track. */
  presets: {
    save(level: PresetLevel, name: string, data: unknown): Promise<Preset>
    list(level?: PresetLevel): Promise<Preset[]>
    delete(id: number): Promise<void>
  }
  helper: {
    status(): Promise<HelperStatus>
    /** Calls back on every status change. Returns a function that stops listening. */
    onStatus(listener: (status: HelperStatus) => void): () => void
    /** Asks the helper to read a track's mixdown header: duration, sample rate, channels. */
    probeTrack(trackId: number): Promise<AudioProbe>
  }
  /**
   * The media shelf (V18): the owner's images, clips and logo, by path, for any track, and each
   * track's cover art. Layers load them from the addresses in src/shared/media.ts.
   */
  media: {
    list(): Promise<MediaItem[]>
    /** Opens a picker for images and clips and puts them on the shelf. Resolves to the picked items, empty if cancelled. */
    addPicked(): Promise<MediaItem[]>
    remove(id: number): Promise<MediaItem[]>
    /** Makes a shelf image the logo (null for none). Resolves to the whole shelf. */
    setLogo(id: number | null): Promise<MediaItem[]>
    coverArt(trackId: number): Promise<CoverArt | null>
    /** Opens a picker for the track's cover art. Resolves to it, or to the old one if cancelled. */
    attachPickedCoverArt(trackId: number): Promise<CoverArt | null>
    removeCoverArt(trackId: number): Promise<void>
  }
}

export const channels = {
  listTracks: 'tracks:list',
  addFromPickedMixdown: 'tracks:add-from-picked-mixdown',
  readMixdown: 'tracks:read-mixdown',
  renameTrack: 'tracks:rename',
  listStems: 'stems:list',
  attachPickedStems: 'stems:attach-picked',
  removeOwnStem: 'stems:remove-own',
  readStem: 'stems:read',
  splitStems: 'stems:split',
  splitJobs: 'stems:jobs',
  splitJobChanged: 'stems:job-changed',
  keyStatus: 'keys:status',
  saveKey: 'keys:save',
  removeKey: 'keys:remove',
  testAnthropicKey: 'keys:test-anthropic',
  backupStatus: 'backup:status',
  chooseBackupFolder: 'backup:choose-folder',
  exportEverything: 'backup:export-everything',
  getProfile: 'profile:get',
  saveProfile: 'profile:save',
  listReleases: 'releases:list',
  getRelease: 'releases:get',
  startRelease: 'releases:start',
  setReleaseCadence: 'releases:set-cadence',
  openReleaseToday: 'releases:open-today',
  actOnPlanStep: 'releases:act-on-step',
  moveReleaseDay: 'releases:move-release-day',
  promoClipsState: 'promo-clips:state',
  requestPromoClips: 'promo-clips:request',
  attachOwnVideo: 'promo-clips:attach-own',
  detachOwnVideo: 'promo-clips:detach-own',
  revealOwnVideo: 'promo-clips:reveal-own',
  releaseCosts: 'releases:costs',
  openStepDrafts: 'drafts:open-step',
  regenerateDraft: 'drafts:regenerate',
  tweakDraft: 'drafts:tweak',
  editDraft: 'drafts:edit',
  markDraftUsed: 'drafts:mark-used',
  reminderSettings: 'reminders:settings',
  saveReminderSettings: 'reminders:save-settings',
  exportPlanCalendar: 'reminders:export-calendar',
  listCheckIns: 'check-ins:list',
  saveCheckIn: 'check-ins:save',
  proposeCheckInChanges: 'check-ins:propose',
  decideProposal: 'check-ins:decide',
  writeRetrospective: 'check-ins:retrospect',
  getMixSetup: 'mix-setup:get',
  saveMixSetup: 'mix-setup:save',
  pickReferenceTracks: 'mix-setup:pick-reference-tracks',
  pickAndReadLiveSet: 'live-set:pick-and-read',
  openMixProject: 'mix-project:open',
  pickMixProjectFolder: 'mix-project:pick-folder',
  mixProjectChanged: 'mix-project:changed',
  analyzeMix: 'mix-analysis:run',
  latestMixRun: 'mix-analysis:latest',
  mixPlayerSources: 'mix-player:sources',
  readMixPlayerSide: 'mix-player:read',
  markReferenceDrop: 'mix-player:mark-drop',
  getAnalysis: 'analysis:get',
  rerunAnalysis: 'analysis:rerun',
  saveAnalysisCorrection: 'analysis:save-correction',
  skipAnalysisCheck: 'analysis:skip-check',
  analysisChanged: 'analysis:changed',
  latestVisions: 'visions:latest',
  generateVisions: 'visions:generate',
  getWorkingVision: 'visions:get-working',
  saveWorkingVision: 'visions:save-working',
  visionTrackCost: 'visions:track-cost',
  remixVision: 'visions:remix',
  recordVisionChoice: 'visions:record-choice',
  listVisionChoices: 'visions:choices',
  getTaste: 'taste:get',
  editTaste: 'taste:edit',
  listSeries: 'series:list',
  createSeries: 'series:create',
  renameSeries: 'series:rename',
  removeSeries: 'series:remove',
  assignSeries: 'series:assign',
  helperStatus: 'helper:status',
  helperStatusChanged: 'helper:status-changed',
  probeTrack: 'helper:probe-track',
  chooseExportOutput: 'exports:choose-output',
  startExport: 'exports:start',
  writeExportFrame: 'exports:write-frame',
  finishExport: 'exports:finish',
  cancelExport: 'exports:cancel',
  revealExport: 'exports:reveal',
  exportPresets: 'export-queue:presets',
  addToExportQueue: 'export-queue:add',
  listExportQueue: 'export-queue:list',
  exportQueueFiles: 'export-queue:files',
  cancelQueuedExport: 'export-queue:cancel',
  retryQueuedExport: 'export-queue:retry',
  claimQueuedExport: 'export-queue:claim',
  queuedExportProgress: 'export-queue:progress',
  completeQueuedExport: 'export-queue:complete',
  failQueuedExport: 'export-queue:fail',
  revealQueuedExport: 'export-queue:reveal',
  exportQueueChanged: 'export-queue:changed',
  safeZones: 'visualizer:safe-zones',
  benchConfig: 'bench:config',
  benchCheckFile: 'bench:check-file',
  benchReport: 'bench:report',
  askVisionNote: 'visualizer:ask-note',
  listMedia: 'media:list',
  addPickedMedia: 'media:add-picked',
  removeMedia: 'media:remove',
  setLogo: 'media:set-logo',
  getCoverArt: 'media:cover-art',
  attachPickedCoverArt: 'media:attach-picked-cover-art',
  removeCoverArt: 'media:remove-cover-art',
  currentVisionHistory: 'vision-history:current',
  recordVisionHistory: 'vision-history:record',
  undoVision: 'vision-history:undo',
  redoVision: 'vision-history:redo',
  saveVisionSnapshot: 'vision-history:save-snapshot',
  listVisionSnapshots: 'vision-history:list-snapshots',
  restoreVisionSnapshot: 'vision-history:restore-snapshot',
  deleteVisionSnapshot: 'vision-history:delete-snapshot',
  savePreset: 'presets:save',
  listPresets: 'presets:list',
  deletePreset: 'presets:delete',
  listSubjectImages: 'subject-images:list',
  generateSubjectImages: 'subject-images:generate',
  regenerateSubjectImage: 'subject-images:regenerate',
  removeSubjectImage: 'subject-images:remove',
  subjectJobs: 'subject-images:jobs',
  subjectJobChanged: 'subject-images:job-changed'
} as const
