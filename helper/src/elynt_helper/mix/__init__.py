"""The Mix & Master Assistant's analyze call (M4): one seam for measurement and checks.

A Live Set, the bounce folder (with which file is the mixdown), references and the track's targets go in;
the measurements, the findings and the "checked and fine" list come out.
"""

from __future__ import annotations

import os
import time
from typing import Any, Callable

from . import checks, space
from .measure import AudioReadError, SilentAudio, ffmpeg_cross_check, load, measure
from .settings import settings_checks, stem_facts

__all__ = ["AudioReadError", "SilentAudio", "analyze_mix"]


def analyze_mix(
    live_set: dict[str, Any],
    mixdown_path: str,
    references: list[str],
    targets: dict[str, Any],
    sections: list[dict[str, Any]] | None = None,
    cross_check: bool = False,
    progress: Callable[[str, float | None], None] = lambda _s, _f=None: None,
    stems: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """`stems` are {path, file, liveTrack}: the bounces of the Live tracks, for the space map (M5) and the
    settings checks (M7), which read each stem's peak and low-end width."""
    started = time.perf_counter()
    progress("Measuring the mixdown", None)
    audio, rate = load(mixdown_path)
    mixdown = {"file": os.path.basename(mixdown_path), **measure(audio, rate, sections)}
    seconds = time.perf_counter() - started
    if cross_check:
        mixdown["crossCheck"] = ffmpeg_cross_check(mixdown_path)
    mixdown_space = space.mid_side_energy(audio, rate)

    measured_refs = []
    ref_spaces = []
    for i, path in enumerate(references):
        progress("Measuring the references", i / len(references))
        ref_audio, ref_rate = load(path)
        measured_refs.append({"path": path, **measure(ref_audio, ref_rate)})
        ref_spaces.append(space.mid_side_energy(ref_audio, ref_rate))

    stem_spaces = []
    facts: dict[str, dict] = {}
    for i, stem in enumerate(stems or []):
        progress("Mapping the space", i / len(stems))
        stem_audio, stem_rate = load(stem["path"])
        stem_spaces.append({"file": stem["file"], "liveTrack": stem.get("liveTrack"), "energy": space.mid_side_energy(stem_audio, stem_rate)})
        if stem.get("liveTrack"):
            facts[stem["liveTrack"]] = stem_facts(stem_audio, stem_rate)

    findings, fine = checks.headroom(mixdown, live_set, targets)

    progress("Checking the Live Set's settings", None)
    setting_findings, setting_fine = settings_checks(live_set, facts, mixdown["samplePeakDbfs"])
    findings += setting_findings
    fine += setting_fine
    return {
        "liveSet": {"creator": live_set.get("creator"), "minorVersion": live_set.get("minorVersion")},
        "mixdown": mixdown,
        "references": measured_refs,
        "spaceMap": space.space_map(mixdown_space, stem_spaces, ref_spaces, targets.get("sideMinusMidDb")),
        "findings": findings,
        "fine": fine,
        # Measuring the mixdown alone (the spec's speed target: about 1 s for a 5-minute track).
        "seconds": round(seconds, 3),
    }
