"""The Mix & Master Assistant's analyze call (M4): one seam for measurement and checks.

A Live Set, the bounce folder (with which file is the mixdown), references and the track's targets go in;
the measurements, the findings and the "checked and fine" list come out.
"""

from __future__ import annotations

import os
import time
from typing import Any, Callable

from . import checks
from .measure import AudioReadError, SilentAudio, ffmpeg_cross_check, load, measure
from .settings import settings_checks, stem_loader

__all__ = ["AudioReadError", "SilentAudio", "analyze_mix"]


def analyze_mix(
    live_set: dict[str, Any],
    mixdown_path: str,
    references: list[str],
    targets: dict[str, Any],
    sections: list[dict[str, Any]] | None = None,
    cross_check: bool = False,
    progress: Callable[[str, float | None], None] = lambda _s, _f=None: None,
    stems: dict[str, str] | None = None,
) -> dict[str, Any]:
    """stems maps a Live track's name to its stem's path; the settings checks (M7) read their peaks."""
    started = time.perf_counter()
    progress("Measuring the mixdown", None)
    audio, rate = load(mixdown_path)
    mixdown = {"file": os.path.basename(mixdown_path), **measure(audio, rate, sections)}
    seconds = time.perf_counter() - started
    if cross_check:
        mixdown["crossCheck"] = ffmpeg_cross_check(mixdown_path)

    measured_refs = []
    for i, path in enumerate(references):
        progress("Measuring the references", i / len(references))
        ref_audio, ref_rate = load(path)
        measured_refs.append({"path": path, **measure(ref_audio, ref_rate)})

    findings, fine = checks.headroom(mixdown, live_set, targets)

    progress("Checking the Live Set's settings", None)
    setting_findings, setting_fine = settings_checks(live_set, stem_loader(stems or {}), mixdown["samplePeakDbfs"])
    findings += setting_findings
    fine += setting_fine
    return {
        "liveSet": {"creator": live_set.get("creator"), "minorVersion": live_set.get("minorVersion")},
        "mixdown": mixdown,
        "references": measured_refs,
        "findings": findings,
        "fine": fine,
        # Measuring the mixdown alone (the spec's speed target: about 1 s for a 5-minute track).
        "seconds": round(seconds, 3),
    }
