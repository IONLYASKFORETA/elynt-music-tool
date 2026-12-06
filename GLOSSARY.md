# Glossary

**Elynt Music Tool**: the suite as a whole; one app, personal to its owner (an EDM producer working in Ableton Live), made of three tools.
_Avoid_: "the visualizer" when the whole suite is meant.

**Visualizer**: the tool that turns one of the owner's tracks into reactive visuals, designed with a live preview and delivered as a rendered video.

**Mix & Master Assistant**: the tool that reads the owner's open Ableton Live project and suggests next steps for mixing and mastering it.

**Release Assistant**: the tool that guides the owner through a marketing strategy for a finished track.

**Track**: one finished or in-progress song by the owner. The unit every tool works on.

**Mixdown**: the single stereo audio file of a whole track.

**Stem**: an audio file holding one part of a track (e.g. kick, bass, lead), rendered separately so it can drive visuals on its own.
_Avoid_: "channel", "layer" (a layer is visual).

**Preset**: a saved set of settings for a visualizer, reusable across tracks.

**Layer**: one visual element in a scene, such as a spectrum, particles, or artwork.
_Avoid_: using "layer" for audio parts; those are stems.

**Scene**: a stack of layers composed together into one look.

**Section**: a span of a track with one musical role, such as intro, build, drop, breakdown, or outro.

**Track analysis**: what the Visualizer learns by listening to a track and its stems: tempo, beats, sections, energy, and its emotion and vibe.

**Mood listen**: the optional step of track analysis where Gemini listens to the mixdown and adds mood detail (mood words, a summary, and how each section feels) to the coarse mood the app reads locally. Runs only when a Gemini key is set.

**Vision**: the art direction for one track (mood, palette, motifs, the look of each section, and how the visuals react), agreed between the owner and the Visualizer before scenes are built.
_Avoid_: "theme", "style" (a vision is made for one track, not reused as-is).

**Reactivity**: how a layer responds to the audio.

**House style**: the single visual world every vision lives inside; for the Visualizer, the spectral, glitch, holographic-chrome poster aesthetic. Tracks differ within it, never outside it.
_Avoid_: "theme" (a vision is per track; the house style is shared by all of them).

**Subject image**: a picture of one of a track's motifs (a machine, a sigil, a figure) in the house style on black or off-white, made ahead of time by the local image model for a Subject layer to show. A track keeps its generated options; the owner picks, regenerates or drops them.
_Avoid_: "asset" (too broad), "artwork" or "cover art" (the release's cover is the owner's own).

**Brief**: the owner's own idea for a track's visuals, given up front in their words, before the Visualizer asks anything.

**Remix**: a fresh take on a chosen vision, steered by a note or by a part borrowed from another vision.
_Avoid_: confusing with a musical remix; a remix here only ever changes visuals.

**Taste profile**: what the Visualizer has learned about the owner's preferences from past picks and overrides; the owner can see and edit it.

**Series**: tracks deliberately linked (such as an EP) so their visions share a family look instead of avoiding each other.

**Layer library**: the fixed set of layer kinds a vision can be built from; the house style's whole vocabulary.

**Moment**: a visual event pinned to an exact bar or beat of a track, on top of what its section's scene already does.

**Transition**: how one section's scene hands over to the next.

**Scope**: what an editor control applies to: the whole video, one section, or one layer. Each scope has its own sliders and note box.

**Note**: a few words the owner types in the editor at a scope ("make the drop angrier"), which Claude turns into a change set for that scope.

**Change set**: the list of concrete edits to a vision that answers a note, checked against the layer library and applied as one undo step.

**Format**: the shape a vision is laid out in: 16:9, 9:16 or 1:1. The owner edits once and every format re-flows from it, with optional tweaks kept per format.
_Avoid_: "aspect" (say format); an export's size, rate and bitrate is its export format, which names the format it lays out in.

**Safe zone**: the part of a format's frame that platform buttons, captions and crops leave clear; important content is kept inside it. Its margins are data, conservative until checked against the platforms' templates.

**Media shelf**: the owner's own reusable images, clips and logo, available to any track's visuals.

**Export queue**: the Visualizer's list of videos waiting to be rendered, including clips other tools have asked for.

**Export preset**: one platform's video settings (YouTube, Vertical, Square, Spotify Canvas): size, frame rate, bitrate, lengths and limits, kept as data so a platform's new limits need no rebuild.
_Avoid_: "preset" alone (a preset is a saved visualizer look).

**Clip request**: the Release Assistant's request to the export queue for a release's promo clips: the track, 1 to 5 moments (a section, maybe with a lead-in), and the formats (about six 9:16 clips at 15 s and 30 s, and a Canvas loop). Every clip plays the same **audio snippet** (one moment's sound, so posts group together on TikTok and Shorts) and shows its own moment's look.

**Live Set**: the owner's Ableton Live project for a track, as saved in its .als file.
_Avoid_: "session", "project file" (when the musical content is meant).

**Live track**: one audio, MIDI, group or return track inside a Live Set.
_Avoid_: "track" alone (a track is the whole song), "channel".

**Bounce**: audio rendered out of a Live Set, either a mixdown or stems, so it can be measured.
_Avoid_: "export" alone (it can also mean a video export).

**Stepping stone**: one concrete, ordered move the Mix & Master Assistant suggests, naming the Live track, the move, where to make it in Live, and why. The owner ticks it off when done.
_Avoid_: "tip", "suggestion", "feedback".

**Mix mode**: the first stage of the Mix & Master Assistant, working on the balance between tracks in a Live Set.

**Master mode**: the second stage of the Mix & Master Assistant, working on the final chain and loudness of the whole track.
_Avoid_: "mastering" for the mode (mastering is the craft; master mode is the tool's stage).

**Reference track**: a released song by another artist that the owner picks for a track, to compare the mix or master against.
_Avoid_: "reference" alone when a visual reference is meant (see the Visualizer).

**A/B player**: the Mix & Master Assistant's player that switches without a gap between the newest mixdown and a reference track, loudness-matched by their measured integrated LUFS (only the louder one is turned down), with jumps to the track's sections. A reference track has no section grid, so only its drop is known: marked by the owner, or detected from its loudness.

**Subgenre**: the EDM style the owner tags a track with (e.g. house, dubstep, DnB). It sets default loudness and dynamics; tone is judged against reference tracks.
_Avoid_: "genre" (always EDM here), "style".

**Loudness target**: the loudness a track's master aims for, chosen per track as either **Club** (loud, for DJ and club play) or **Streaming** (about where streaming services play it).

**Mastering Set**: a separate Live Set, built from a track's bounced mixdown, where the master chain lives.
_Avoid_: mastering on the mix's Main track.

**Space**: one region of a mix, defined by a frequency band (sub, low, low-mid, presence, air) and by where it sits in mid/side.

**Space map**: the grid of every space in a mix, showing which Live track fills each one and where they collide.

**Finding**: a problem a check found in a mix or master, with its Live track, what was measured, the target, and a confidence label: *measured* (the audio shows it), *best guess*, or *from settings* (read from the Live Set only). Stepping stones are written from findings.

**Checked and fine**: what a check looked at and found fine, including settings that look bad on paper but measure fine, so the owner doesn't chase non-problems.

**Headroom**: how far the mix's peaks sit below full scale before mastering; the mix peaks should be at −6 to −3 dBTP, with nothing limiting the Main track.

**Artist profile**: what the owner tells the suite once, so every tool fits them: artist name and links, subgenres, audience snapshot, budget, distributor and platforms, past releases, reference artists, voice, and default goal. Shared by all three tools.

**Release**: one track put out to the public on a release day. In v1 a release is always a single.
_Avoid_: "drop" (a drop is a section).

**Release day**: the date a release goes live everywhere. Every step of a release plan is dated from it.

**Release plan**: the dated list of steps the Release Assistant builds for one release, counting back from release day and running until the last check-in.

**Playbook**: the fixed set of steps and timings that ships with the Release Assistant. A release plan is built from the playbook and then personalized.

**Compressed plan**: the release plan for a release day under 21 days away. The Spotify pitch is lost, so its steps are left out, and steps already overdue are moved to the day the plan was built.

**Posting cadence**: how many posts a week the plan asks for in each stretch (build-up R−14 to R−8, launch R−7 to R+7, after R+8 to R+28). The plan turns it into dated **posting days**; release day is always one.

**Draft**: text the Release Assistant writes for the owner to post or send themselves, such as a caption, a pitch, or an email. The suite never posts or sends a draft on its own.

**Check-in**: a point after release day (7 and 28 days) where the owner types in a few numbers and the release plan adapts.

**Proposal**: a change to the rest of a release plan suggested at the R+7 check-in (add a step, move a step, change the posting cadence, or spend held-back budget). The owner accepts or rejects each one; only accepted ones change the plan.

**Retrospective**: what worked, what didn't and 2 or 3 things to try, written at the R+28 check-in. It closes the release, and the next release's coaching and drafts read it.
