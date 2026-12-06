"""The space mapper (M5; spec #44, module 4): how each stem fills the 5 bands x mid/side.

For each stem, its energy in each band of its mid and its side signal; each stem's share of a cell is its
energy there over all the stems' energy there. Side cells also carry the mixdown's side-vs-mid level per
band, compared with the references (or a rough table without them). Problem cells: two or more Live
tracks sharing a space that carries real energy (a collision), and side energy too wide or too narrow.
"""

from __future__ import annotations

import os
from typing import Any

import numpy as np

from .measure import BANDS, FLOOR_DB

ZONES = ("mid", "side")

# A stem with at least this share of a cell counts as filling it; two or more such stems collide.
COLLISION_SHARE = 0.3
# A cell this far under the whole mixdown's energy (dB) is too quiet to be a collision.
COLLISION_MIN_CELL_DB = -30.0
# A side cell (or, for "too narrow", its band) this far under the whole mixdown is too quiet to judge.
SIDE_MIN_CELL_DB = -40.0
# Side-vs-mid may sit this far either side of the references' before it is flagged.
REFERENCE_TOLERANCE_DB = 6.0
# Shares smaller than this are left out of a cell's list.
MIN_LISTED_SHARE = 1e-4

# Side minus mid (dB) per band when there are no references: rough, from common practice, not measured.
# The sub and low bands are kept near mono (spec #44, story 16), with or without references.
# Keep in step with ROUGH_SIDE_MINUS_MID_DB in src/shared/mix-setup.ts.
ROUGH_SIDE_MINUS_MID_DB: dict[str, dict[str, float]] = {
    "sub": {"min": FLOOR_DB, "max": -20},
    "low": {"min": FLOOR_DB, "max": -12},
    "low-mid": {"min": -24, "max": -6},
    "presence": {"min": -24, "max": -4},
    "air": {"min": -24, "max": -3},
}
MONO_BANDS = ("sub", "low")


def mid_side_energy(audio: np.ndarray, rate: int) -> dict[str, np.ndarray]:
    """Energy (power x seconds) in each band of the mid and of the side signal."""
    from scipy.signal import welch

    left, right = audio[:, 0], audio[:, 1]
    seconds = len(audio) / rate
    out = {}
    for zone, signal in (("mid", (left + right) * 0.5), ("side", (left - right) * 0.5)):
        freqs, power = welch(signal, rate, nperseg=min(len(signal), 8192), noverlap=0, detrend=False)
        out[zone] = np.array(
            [power[(freqs >= low) & (freqs < (high if high is not None else np.inf))].sum() * seconds for _, low, high in BANDS]
        )
    return out


def _db(ratio: float) -> float:
    return float(10 * np.log10(max(ratio, 10 ** (FLOOR_DB / 10))))


def side_minus_mid(energy: dict[str, np.ndarray]) -> list[float]:
    return [round(_db(s / m) if m > 0 else (0.0 if s > 0 else FLOOR_DB), 2) for m, s in zip(energy["mid"], energy["side"])]


def _fmt(value: float) -> str:
    return f"{value:.1f}".replace("-", "−")


def _names(tracks: list[str]) -> str:
    return tracks[0] if len(tracks) == 1 else ", ".join(tracks[:-1]) + " and " + tracks[-1]


def space_map(
    mixdown: dict[str, np.ndarray],
    stems: list[dict[str, Any]],
    references: list[dict[str, np.ndarray]],
    side_targets: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """The 5 x 2 grid. `stems` are {file, liveTrack, energy} with energy from mid_side_energy."""
    rough_table = {band: {**ROUGH_SIDE_MINUS_MID_DB[band], **((side_targets or {}).get(band) or {})} for band, _, _ in BANDS}
    total = float(mixdown["mid"].sum() + mixdown["side"].sum())
    mix_smm = side_minus_mid(mixdown)
    ref_smm = [side_minus_mid(r) for r in references]

    def cell_db(zone: str, i: int) -> float:
        return round(_db(float(mixdown[zone][i]) / total), 2) if total > 0 else FLOOR_DB

    cells: list[dict[str, Any]] = []
    for zone in ZONES:
        for i, (band, _, _) in enumerate(BANDS):
            energies = [(s, float(s["energy"][zone][i])) for s in stems]
            in_cell = sum(e for _, e in energies)
            shares = sorted(
                (
                    {"liveTrack": s["liveTrack"], "file": s["file"], "name": _label(s), "share": round(e / in_cell, 4)}
                    for s, e in energies
                    if in_cell > 0 and e / in_cell >= MIN_LISTED_SHARE
                ),
                key=lambda x: -x["share"],
            )
            cells.append(
                {
                    "id": f"{band}-{zone}",
                    "band": band,
                    "zone": zone,
                    "energyDb": cell_db(zone, i),
                    "shares": shares,
                    "leader": shares[0]["name"] if shares else None,
                    "sideMinusMidDb": mix_smm[i] if zone == "side" else None,
                    "referenceSideMinusMidDb": (
                        round(float(np.mean(ref_smm_band)), 2) if zone == "side" and (ref_smm_band := [r[i] for r in ref_smm]) else None
                    ),
                    "target": None,
                    "rough": zone == "side" and not references,
                    "problems": [],
                }
            )

    by_id = {c["id"]: c for c in cells}
    for c in cells:
        fillers = [s["name"] for s in c["shares"] if s["share"] >= COLLISION_SHARE]
        if len(fillers) >= 2 and c["energyDb"] >= COLLISION_MIN_CELL_DB:
            c["problems"].append(
                {
                    "kind": "collision",
                    "liveTracks": fillers,
                    "title": f"{_names(fillers)} fill the same {c['band']} {c['zone']} space",
                    "detail": _names([f"{s['name']} has {round(s['share'] * 100)}%" for s in c["shares"] if s["share"] >= COLLISION_SHARE])
                    + " of the energy here, so they mask each other. Give one of them the space and move the other out of it.",
                }
            )
        if c["zone"] == "side":
            _side_problem(c, by_id[f"{c['band']}-mid"], rough_table[c["band"]])

    return {"bands": [b for b, _, _ in BANDS], "cells": cells, "flagged": [c["id"] for c in cells if c["problems"]]}


def _label(stem: dict[str, Any]) -> str:
    return stem["liveTrack"] or os.path.splitext(os.path.basename(stem["file"]))[0]


def _side_problem(side: dict[str, Any], mid: dict[str, Any], rough: dict[str, float]) -> None:
    band = side["band"]
    ref = side["referenceSideMinusMidDb"]
    if ref is None:
        target = dict(rough)
    elif band in MONO_BANDS:
        target = {"min": FLOOR_DB, "max": min(ref + REFERENCE_TOLERANCE_DB, rough["max"])}
    else:
        target = {"min": round(ref - REFERENCE_TOLERANCE_DB, 2), "max": round(ref + REFERENCE_TOLERANCE_DB, 2)}
    side["target"] = target
    value = side["sideMinusMidDb"]
    against = "the rough target" if ref is None else "your references"
    range_text = f"{_fmt(target['min'])} to {_fmt(target['max'])} dB" if target["min"] > FLOOR_DB else f"under {_fmt(target['max'])} dB"

    if value > target["max"] and side["energyDb"] >= SIDE_MIN_CELL_DB:
        tracks = [s["name"] for s in side["shares"] if s["share"] >= COLLISION_SHARE] or ([side["leader"]] if side["leader"] else [])
        mono = " Low end this wide thins out in mono, on club systems and on phones." if band in MONO_BANDS else ""
        side["problems"].append(
            {
                "kind": "too-wide",
                "liveTracks": tracks,
                "title": f"The {band} is too wide",
                "detail": f"Side sits {_fmt(value)} dB against mid in the {band}; {against} put it {range_text}."
                + (f" Most of the side here is {_names(tracks)}." if tracks else "")
                + mono,
            }
        )
    elif value < target["min"] and max(side["energyDb"], mid["energyDb"]) >= SIDE_MIN_CELL_DB:
        tracks = [s["name"] for s in mid["shares"] if s["share"] >= COLLISION_SHARE] or ([mid["leader"]] if mid["leader"] else [])
        side["problems"].append(
            {
                "kind": "too-narrow",
                "liveTracks": tracks,
                "title": f"The {band} is narrower than it could be",
                "detail": f"Side sits {_fmt(value)} dB against mid in the {band}; {against} put it {range_text}."
                + (f" {_names(tracks)} fill{'s' if len(tracks) == 1 else ''} this band in the middle." if tracks else ""),
            }
        )
