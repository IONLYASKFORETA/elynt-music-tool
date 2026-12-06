"""Check rules (spec #44, module 5): measurements and Live Set settings in, findings and "checked and fine" out.

M4 has the first one, headroom: mix peaks should sit at −6 to −3 dBTP, with nothing limiting the Main track.
Each finding carries the Live track, what was measured, the target and a confidence label:
"measured" (the audio shows it), "guess" (a best guess) or "setting" (read from the Live Set only).
"""

from __future__ import annotations

import re
from typing import Any

DEFAULT_MIX_PEAK_DBTP = {"min": -6, "max": -3}

# A limiter on Main within this many dB of its ceiling is taken to be limiting.
LIMITING_MARGIN_DB = 1.0

# Third-party limiters and maximizers, matched on the plug-in's name.
LIMITER_PLUGIN = re.compile(r"limit|pro-l|\bl[1-4]\b|maxim|ozone|elevate|invisible|wlm|smart:limit", re.IGNORECASE)


def _fmt(value: float) -> str:
    return f"{value:.1f}".replace("-", "−")


def headroom(mixdown: dict[str, Any], live_set: dict[str, Any], targets: dict[str, Any]) -> tuple[list[dict], list[dict]]:
    """The headroom check: the mixdown's true peak against the mix peak target, and any limiter on Main."""
    target = {**DEFAULT_MIX_PEAK_DBTP, **(targets.get("mixPeakDbtp") or {})}
    main = live_set.get("main")
    main_name = main["name"] if isinstance(main, dict) else "Main"
    findings: list[dict] = []
    fine: list[dict] = []

    peak = mixdown["truePeakDbtp"]
    clips = mixdown["clipping"]
    measured = {"label": "Mix true peak", "unit": "dBTP", "value": peak}
    base = {"check": "headroom", "step": "Headroom", "space": [], "liveTrack": main_name, "where": main_name}
    middle = (target["min"] + target["max"]) / 2
    range_text = f"{_fmt(target['min'])} to {_fmt(target['max'])} dBTP"

    if peak > target["max"] or clips["runs"] > 0:
        detail = (
            f"Peaks reach {_fmt(peak)} dBTP. Aim for {range_text} so mastering has room to work. "
            f"Bring the whole mix down about {_fmt(max(peak - middle, 0.5))} dB (lower the Live tracks, "
            f"or a Utility first on {main_name}), not with a limiter."
        )
        if clips["runs"] > 0:
            detail += f" The bounce clips {clips['runs']} time{'s' if clips['runs'] != 1 else ''} (longest run {clips['longestRun']} samples)."
        findings.append(
            {**base, "id": "headroom.peaks-too-hot", "title": "Mix peaks are too hot to master",
             "detail": detail, "measured": measured, "target": target, "confidence": "measured"}
        )
    elif peak < target["min"]:
        findings.append(
            {**base, "id": "headroom.peaks-too-low", "title": "Mix peaks are lower than they need to be",
             "detail": f"Peaks reach only {_fmt(peak)} dBTP. Aim for {range_text}: bring the mix up about "
             f"{_fmt(middle - peak)} dB so quiet details stay well above the noise when it is mastered.",
             "measured": measured, "target": target, "confidence": "measured"}
        )
    else:
        fine.append(
            {"id": "headroom.peaks", "check": "headroom", "title": f"Mix peaks sit at {_fmt(peak)} dBTP",
             "detail": f"Inside {range_text}, with no clipping.", "measured": measured, "target": target}
        )

    if isinstance(main, dict):
        for path, device in _limiters(main.get("devices") or [], [main_name]):
            where = " › ".join(path)
            if device.get("on") is False:
                fine.append(
                    {"id": "headroom.main-limiter", "check": "headroom", "title": f"{device['name']} on {main_name} is off",
                     "detail": "It is switched off, so it isn't touching the mix."}
                )
                continue
            ceiling = _ceiling(device)
            if ceiling is None:
                findings.append(
                    {**base, "id": "headroom.main-limiter", "where": where,
                     "title": f"A limiter is on the {main_name} track",
                     "detail": f"{device['name']} is on {main_name}. Switch it off for mix bounces: limiting belongs "
                     "in mastering, and it hides how much headroom the mix really has.",
                     "measured": measured, "target": target, "confidence": "setting"}
                )
            elif peak >= ceiling - LIMITING_MARGIN_DB:
                findings.append(
                    {**base, "id": "headroom.main-limiter", "where": where,
                     "title": f"The Limiter on {main_name} is squashing the mix",
                     "detail": f"Peaks reach {_fmt(peak)} dBTP, right at its {_fmt(ceiling)} dB ceiling, so it is limiting. "
                     "Switch it off for mix bounces and leave limiting to mastering.",
                     "measured": measured, "target": target, "confidence": "measured"}
                )
            else:
                fine.append(
                    {"id": "headroom.main-limiter", "check": "headroom",
                     "title": f"The Limiter on {main_name} never reaches its ceiling",
                     "detail": f"It is on, but peaks stay at {_fmt(peak)} dBTP, well under its {_fmt(ceiling)} dB ceiling, "
                     "so it isn't limiting.", "measured": measured}
                )
    return findings, fine


def _limiters(devices: list[dict], path: list[str]):
    """Limiters in a chain, racks included, with their path from the Live track."""
    for device in devices:
        here = [*path, device["name"]]
        if _is_limiter(device):
            yield here, device
        for branch in [*(device.get("branches") or []), *(device.get("returnBranches") or [])]:
            yield from _limiters(branch.get("devices") or [], here)


def _is_limiter(device: dict) -> bool:
    if device.get("kind") == "native":
        return device.get("type") == "Limiter"
    if device.get("kind") == "plugin":
        names = [device.get("name"), (device.get("plugin") or {}).get("name")]
        return any(isinstance(n, str) and LIMITER_PLUGIN.search(n) for n in names)
    return False


def _ceiling(device: dict) -> float | None:
    if device.get("kind") != "native":
        return None
    value = (device.get("parameters") or {}).get("Ceiling", {}).get("value")
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None
