/**
 * The suite's schema history (ADR 0002: one SQLite file for the whole suite).
 *
 * To add tables, append a migration with the next version number. Never edit
 * or reorder a migration that has shipped: databases on disk have already run it.
 * Two branches that both add the same version number fail at startup, so rebase and renumber.
 */
export interface Migration {
  version: number
  name: string
  sql: string
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'tracks',
    sql: `
      CREATE TABLE tracks (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        title        TEXT NOT NULL,
        mixdown_path TEXT NOT NULL UNIQUE COLLATE NOCASE, -- Windows paths ignore case
        added_at     TEXT NOT NULL
      );
    `
  },
  {
    version: 2,
    name: 'api_usage',
    sql: `
      -- One row per Claude call, so cost can be shown per tool, track or release.
      CREATE TABLE api_usage (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        called_at          TEXT NOT NULL,
        tool               TEXT NOT NULL,              -- visualizer, mix-master, release or suite
        track_id           INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
        release_id         INTEGER,                    -- the releases table arrives with the Release Assistant
        tier               TEXT NOT NULL,              -- fast or strongest
        model              TEXT NOT NULL,              -- the model that actually answered
        input_tokens       INTEGER NOT NULL,
        output_tokens      INTEGER NOT NULL,
        cache_read_tokens  INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_usd           REAL NOT NULL
      );
      CREATE INDEX api_usage_track ON api_usage (track_id);
      CREATE INDEX api_usage_release ON api_usage (release_id);
    `
  },
  {
    version: 3,
    name: 'artist profile',
    // One suite-wide row (id is always 1). List and map fields are JSON text.
    sql: `
      CREATE TABLE artist_profile (
        id                 INTEGER PRIMARY KEY CHECK (id = 1),
        artist_name        TEXT,
        links              TEXT NOT NULL DEFAULT '{}',
        main_subgenre      TEXT,
        other_subgenres    TEXT NOT NULL DEFAULT '[]',
        followers          TEXT NOT NULL DEFAULT '{}',
        spotify_monthly_listeners INTEGER,
        budget_per_release REAL,
        distributor        TEXT,
        platforms          TEXT NOT NULL DEFAULT '[]',
        reference_artists  TEXT NOT NULL DEFAULT '[]',
        default_goal       TEXT,
        updated_at         TEXT NOT NULL
      );
    `
  },
  {
    version: 4,
    name: 'artist profile voice, setup check and past releases',
    // JSON text, read through createProfileStore. Older rows get the empty values.
    sql: `
      ALTER TABLE artist_profile ADD COLUMN voice TEXT NOT NULL
        DEFAULT '{"examples":[],"tone":null,"emoji":null,"caps":null,"neverSay":[]}';
      ALTER TABLE artist_profile ADD COLUMN setup_check TEXT NOT NULL
        DEFAULT '{"customReleaseDates":null,"spotifyForArtistsClaimed":null,"tiktokArtistAccount":null,"soundcloudPlan":null}';
      ALTER TABLE artist_profile ADD COLUMN past_releases TEXT NOT NULL DEFAULT '[]';
    `
  },
  {
    version: 5,
    name: 'mix setup',
    // Mix & Master per-track setup (M3). One row per track, written the first time it is set up.
    // reference_tracks is a JSON list of file paths, in the order they were added.
    sql: `
      CREATE TABLE mix_setup (
        track_id         INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        subgenre         TEXT,                        -- an id from src/shared/subgenres.ts
        loudness_target  TEXT NOT NULL,               -- club or streaming
        reference_tracks TEXT NOT NULL DEFAULT '[]',
        updated_at       TEXT NOT NULL
      );
    `
  },
  {
    version: 6,
    name: 'stems',
    // A track's stems, as file paths. source is 'own' (bounced by the owner) or 'split' (AI-split by the helper).
    // A track holds one set at a time: the owner's own stems replace a split set.
    sql: `
      CREATE TABLE stems (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id  INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        name      TEXT NOT NULL,
        path      TEXT NOT NULL COLLATE NOCASE, -- Windows paths ignore case
        source    TEXT NOT NULL CHECK (source IN ('own', 'split')),
        model     TEXT,                         -- the separation model, for split stems
        added_at  TEXT NOT NULL,
        UNIQUE (track_id, path)
      );
      CREATE INDEX stems_track ON stems (track_id);
    `
  },
  {
    version: 7,
    name: 'track analysis',
    // Track analysis (V1), one row per track. On the track, not in the Visualizer, because
    // Mix & Master and Release read the same sections. result is TrackAnalysis as JSON.
    sql: `
      CREATE TABLE track_analysis (
        track_id    INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        status      TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
        result      TEXT,          -- the latest result, kept while a re-run is queued
        error       TEXT,
        analyzed_at TEXT,          -- when result was made
        updated_at  TEXT NOT NULL  -- when status last changed; the queue runs oldest first
      );
    `
  },
  {
    version: 8,
    name: 'what I heard check',
    // The "What I heard" check (V3). The owner's corrections overwrite result in place, so every
    // tool reads them; check says whether the owner confirmed it, skipped it, or hasn't seen it yet.
    sql: `
      ALTER TABLE track_analysis ADD COLUMN check_state TEXT NOT NULL DEFAULT 'unchecked'
        CHECK (check_state IN ('unchecked', 'confirmed', 'skipped'));
      ALTER TABLE track_analysis ADD COLUMN checked_at TEXT;
    `
  },
  {
    version: 9,
    name: 'releases and plan steps',
    // Release Assistant (R1). A release records the playbook version that built its plan; a plan
    // step holds only its dates and status, and reads its What/Why/How from that playbook version,
    // so an app update with a newer playbook never rewrites a running release.
    sql: `
      CREATE TABLE releases (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id          INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        release_day       TEXT NOT NULL,               -- YYYY-MM-DD
        playbook_version  INTEGER NOT NULL,
        subgenre_override TEXT,                        -- per-release overrides; null uses the profile
        budget_override   REAL,
        goal_override     TEXT,
        status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
        started_at        TEXT NOT NULL
      );
      CREATE INDEX releases_track ON releases (track_id);

      CREATE TABLE plan_steps (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        release_id    INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        position      INTEGER NOT NULL,              -- order in the plan
        step_id       TEXT NOT NULL,                 -- the playbook step id
        offset_days   INTEGER NOT NULL,              -- days from release day, as the playbook placed it
        due_date      TEXT NOT NULL,                 -- YYYY-MM-DD
        hard_deadline INTEGER NOT NULL CHECK (hard_deadline IN (0, 1)),
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped', 'missed')),
        moved_from    TEXT,                          -- the due date before the owner moved it
        UNIQUE (release_id, step_id)
      );
      CREATE INDEX plan_steps_release ON plan_steps (release_id, position);
    `
  },
  {
    version: 10,
    name: 'subject images',
    // Subject images (V9), generated by the helper's local image model ahead of time. The PNG
    // stays on disk; this holds its path, the prompt and seed it came from, and how long it took.
    sql: `
      CREATE TABLE subject_images (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        motif      TEXT NOT NULL,
        ground     TEXT NOT NULL CHECK (ground IN ('black', 'off-white')),
        prompt     TEXT NOT NULL,
        path       TEXT NOT NULL UNIQUE COLLATE NOCASE, -- Windows paths ignore case
        seed       INTEGER NOT NULL,
        model      TEXT NOT NULL,
        width      INTEGER NOT NULL,
        height     INTEGER NOT NULL,
        seconds    REAL NOT NULL,                       -- generation time on this machine
        created_at TEXT NOT NULL
      );
      CREATE INDEX subject_images_track ON subject_images (track_id);
    `
  },
  {
    version: 11,
    name: 'media shelf and cover art',
    // The media shelf (V18): the owner's own images, clips and logo, by path, for any track.
    // At most one row is the logo. A track's cover art is offered to its vision, never required.
    sql: `
      CREATE TABLE media_shelf (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        type             TEXT NOT NULL CHECK (type IN ('image', 'clip')),
        path             TEXT NOT NULL UNIQUE COLLATE NOCASE, -- Windows paths ignore case
        is_logo          INTEGER NOT NULL DEFAULT 0 CHECK (is_logo IN (0, 1)),
        duration_seconds REAL,          -- clips only
        fps              REAL,          -- clips only
        added_at         TEXT NOT NULL
      );
      CREATE UNIQUE INDEX media_shelf_one_logo ON media_shelf (is_logo) WHERE is_logo = 1;
      CREATE TABLE track_cover_art (
        track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        path     TEXT NOT NULL
      );
    `
  },
  {
    version: 12,
    name: 'vision history, snapshots and presets',
    // Visualizer undo, snapshots and presets (V15). History keeps every state of a vision as a
    // whole, as JSON, keyed by a vision key (the editor's vision of a track for now), so whatever
    // a vision holds gets undo. cursor is the seq of the state showing; later seqs are redo.
    sql: `
      CREATE TABLE vision_history (
        vision_key  TEXT NOT NULL,
        seq         INTEGER NOT NULL,
        vision      TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        PRIMARY KEY (vision_key, seq)
      );
      CREATE TABLE vision_history_cursor (
        vision_key TEXT PRIMARY KEY,
        seq        INTEGER NOT NULL
      );
      CREATE TABLE vision_snapshots (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        vision_key TEXT NOT NULL,
        name       TEXT NOT NULL,
        vision     TEXT NOT NULL,
        saved_at   TEXT NOT NULL
      );
      CREATE INDEX vision_snapshots_key ON vision_snapshots (vision_key);
      -- Presets are the owner's, not a track's: a layer, a scene or a whole vision, as JSON.
      CREATE TABLE presets (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        level    TEXT NOT NULL CHECK (level IN ('layer', 'scene', 'vision')),
        name     TEXT NOT NULL,
        data     TEXT NOT NULL,
        saved_at TEXT NOT NULL
      );
    `
  },
  {
    version: 13,
    name: 'visions',
    // The vision flow (V10). vision_sets keeps every run: the brief, the tap questions and answers,
    // and Claude's three checked visions (VisionPlan[] as JSON), with what the run cost.
    // track_vision is the vision the scene editor shows and saves, as the renderer's Vision JSON;
    // from_set/from_index say which of a set's visions it was built from (null: the default one).
    sql: `
      CREATE TABLE vision_sets (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        brief      TEXT NOT NULL DEFAULT '',
        questions  TEXT NOT NULL DEFAULT '[]',
        answers    TEXT NOT NULL DEFAULT '{}',
        visions    TEXT NOT NULL,
        attempts   INTEGER NOT NULL,
        cost_usd   REAL NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX vision_sets_track ON vision_sets (track_id);
      CREATE TABLE track_vision (
        track_id   INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        vision     TEXT NOT NULL,
        from_set   INTEGER REFERENCES vision_sets(id) ON DELETE SET NULL,
        from_index INTEGER,
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    version: 14,
    name: 'mix projects',
    // The Mix & Master project folder (M2), picked once per track. The app reads the newest .als
    // at its top and the bounces in its `Elynt Bounces` subfolder each time, so only the folder is kept.
    sql: `
      CREATE TABLE mix_projects (
        track_id  INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        folder    TEXT NOT NULL,
        picked_at TEXT NOT NULL
      );
    `
  },
  {
    version: 15,
    name: 'release plan rules',
    // Release Assistant plan rules (R2). planned_on is the day the plan was built, so the
    // short-notice rule reads the same every time the plan is rebuilt. cadence is the owner's
    // posting cadence as JSON, null for the default. hidden_steps lists, as JSON, the playbook
    // steps the owner didn't qualify for; each joins the plan once the profile qualifies. Streams
    // in the last 28 days gate Marquee and Showcase.
    sql: `
      ALTER TABLE releases ADD COLUMN planned_on TEXT;
      ALTER TABLE releases ADD COLUMN hidden_steps TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE releases ADD COLUMN compressed INTEGER NOT NULL DEFAULT 0 CHECK (compressed IN (0, 1));
      ALTER TABLE releases ADD COLUMN cadence TEXT;
      ALTER TABLE artist_profile ADD COLUMN spotify_streams_28d INTEGER;
    `
  },
  {
    version: 17,
    name: 'vision-choices',
    // Pick, remix and overrides (V11): every pick, remix and light override Aden makes, as a
    // VisionChoice JSON value, kept for the taste profile (V19) to learn from. Undo doesn't remove one.
    sql: `
      CREATE TABLE vision_choices (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        choice     TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX vision_choices_track ON vision_choices (track_id);
    `
  },
  {
    version: 18,
    name: 'export queue',
    // The export queue (V17): videos waiting to render, oldest first, one at a time. Any tool can
    // ask (requested_by); renders from one request share a batch. spec and plan are JSON
    // (RenderSpec, RenderPlan). A done row is a finished video attached to its track.
    sql: `
      CREATE TABLE export_queue (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        batch        TEXT NOT NULL,
        track_id     INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        requested_by TEXT NOT NULL,
        preset       TEXT NOT NULL,
        spec         TEXT NOT NULL,
        plan         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        frames_done  INTEGER NOT NULL DEFAULT 0,
        output_path  TEXT,
        bytes        INTEGER,
        error        TEXT,
        queued_at    TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
      CREATE INDEX export_queue_status ON export_queue (status, id);
      CREATE INDEX export_queue_track ON export_queue (track_id);
      CREATE INDEX export_queue_batch ON export_queue (batch);
    `
  },
  {
    version: 20,
    name: 'check-ins',
    // Release Assistant check-ins (R8): one row per release and kind (baseline on release day,
    // d7, d28). numbers holds what was typed in, every field nullable; derived holds save rate,
    // streams per listener and follower gain as of the last save. proposals (R+7) and
    // retrospective (R+28) are written by the check-in analyst (R9).
    sql: `
      CREATE TABLE check_ins (
        release_id    INTEGER NOT NULL REFERENCES releases (id) ON DELETE CASCADE,
        kind          TEXT NOT NULL CHECK (kind IN ('baseline', 'd7', 'd28')),
        numbers       TEXT NOT NULL,
        derived       TEXT NOT NULL,
        proposals     TEXT,
        retrospective TEXT,
        saved_at      TEXT NOT NULL,
        PRIMARY KEY (release_id, kind)
      );
    `
  },
  {
    version: 19,
    name: 'drafts and step coaching',
    // Release Assistant drafts (R5): text Claude writes on the step that first uses it, which the
    // owner copies, edits, regenerates or tweaks. Release-wide kinds (the track description, the
    // Spotify pitch) keep one set per release whichever step wrote them. Coaching is Claude's
    // tailored Why and How for a step, written once when the step is first opened.
    sql: `
      CREATE TABLE drafts (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        release_id   INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        step_id      TEXT NOT NULL,                 -- the playbook step it was written on
        kind         TEXT NOT NULL,                 -- a playbook draft kind
        option_index INTEGER NOT NULL DEFAULT 0,    -- 0 to 2 for kinds offered as 3 options
        text         TEXT NOT NULL,
        used         INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
        edited       INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
      CREATE INDEX drafts_release ON drafts (release_id, kind, step_id);
      CREATE TABLE step_coaching (
        release_id INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        step_id    TEXT NOT NULL,
        why        TEXT NOT NULL,
        how        TEXT NOT NULL,
        written_at TEXT NOT NULL,
        PRIMARY KEY (release_id, step_id)
      );
    `
  },
  {
    version: 22,
    name: 'promo clips',
    // Release Assistant promo clips (R11). clip_requests records each request a release sent to
    // the export queue: its batch (the queue's export_queue.batch), the moments as JSON
    // (ClipMoment[]), which moment is the shared audio snippet, and whether titled twins were
    // asked for. The newest request is the release's clips. step_videos holds a video of the
    // owner's own, attached to a step instead of a clip; the file stays where it is (ADR 0002).
    sql: `
      CREATE TABLE clip_requests (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        release_id   INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        batch        TEXT NOT NULL,
        moments      TEXT NOT NULL,
        snippet      INTEGER NOT NULL,
        titled       INTEGER NOT NULL DEFAULT 0 CHECK (titled IN (0, 1)),
        requested_at TEXT NOT NULL
      );
      CREATE INDEX clip_requests_release ON clip_requests (release_id, id);
      CREATE TABLE step_videos (
        release_id  INTEGER NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
        step_id     TEXT NOT NULL,
        path        TEXT NOT NULL,
        attached_at TEXT NOT NULL,
        PRIMARY KEY (release_id, step_id)
      );
    `
  },
  {
    version: 21,
    name: 'reminders',
    // The reminder service (R10). One row of settings (times are the owner's local HH:MM), and a
    // log of the notifications already shown, by key, so a restart never shows one twice.
    sql: `
      CREATE TABLE reminder_settings (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        morning_time TEXT NOT NULL,
        quiet_from   TEXT NOT NULL,
        quiet_to     TEXT NOT NULL
      );
      CREATE TABLE reminders_sent (
        key     TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL
      );
    `
  },
  {
    version: 24,
    name: 'release budget boosts',
    // R+7 proposals (R9): held-back budget the owner agreed to spend, as a JSON list of
    // { amount, on }. Proposals and the retrospective live on check_ins (migration 20).
    sql: `
      ALTER TABLE releases ADD COLUMN budget_boosts TEXT NOT NULL DEFAULT '[]';
    `
  },
  {
    version: 25,
    name: 'taste profile and series',
    // Memory across tracks (V19). The taste profile's learned lines are worked out from
    // vision_choices each time; this one row keeps only Aden's edits: his own words, and the keys
    // of learned lines he hid (JSON list). A series groups tracks (an EP) whose visions share a
    // family look; a track is in at most one.
    sql: `
      CREATE TABLE taste_profile (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        own_words  TEXT NOT NULL DEFAULT '',
        hidden     TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE series (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE track_series (
        track_id  INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        series_id INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE
      );
      CREATE INDEX track_series_series ON track_series (series_id);
    `
  },
  {
    version: 16,
    name: 'mix runs',
    // Each Analyze in the Mix & Master Assistant (M4): the Live Set it read and the helper's whole answer
    // (measurements, findings, "checked and fine") as JSON. Kept per run so re-runs can compare (M10).
    // 15 is taken by the Release Assistant's date rules (R2).
    sql: `
      CREATE TABLE mix_runs (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id      INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        live_set_path TEXT NOT NULL,
        result        TEXT NOT NULL,
        ran_at        TEXT NOT NULL
      );
      CREATE INDEX mix_runs_track ON mix_runs (track_id, id);
    `
  },
  {
    version: 28,
    name: 'mix reference drops',
    // The A/B player (M11): where the owner marked a reference track's drop, per track, so the drop
    // jump lands on it. Reference tracks have no section grid; without a mark the player detects one.
    sql: `
      CREATE TABLE mix_reference_drops (
        track_id       INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        reference_path TEXT NOT NULL COLLATE NOCASE, -- Windows paths ignore case
        drop_start     REAL NOT NULL,
        PRIMARY KEY (track_id, reference_path)
      );
    `
  }
]
