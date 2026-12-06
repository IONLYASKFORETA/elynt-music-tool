"""The measurement engine (M4): loudness, peaks, clipping, dynamics, band spectrum and per-section loudness.

CPU only. Loudness and true peak come from pyebur128 (libebur128, MIT), which follows EBU R 128 /
ITU-R BS.1770-4; FFmpeg's `ebur128` filter is an optional cross-check. Conformance with EBU Tech 3341
and 3342 is tested in tests/test_mix_analyze.py.
"""

from __future__ import annotations

import re
import shutil
import subprocess
from typing import Any

import numpy as np

# Frames fed to the meter at a time. Short-term and momentary loudness are read after each hop.
HOP_SECONDS = 0.1

# A sample at or over this counts toward a clip (−0.01 dBFS, so float bounces that touch 0 dBFS count).
CLIP_LEVEL = 10 ** (-0.01 / 20)
# This many samples in a row at full scale is a clip; one or two is just a loud peak.
CLIP_RUN = 3

# The five bands of a space (GLOSSARY.md: Space; src/shared/mix-setup.ts BANDS). Hz; None is open-ended.
BANDS: list[tuple[str, float, float | None]] = [
    ("sub", 20, 60),
    ("low", 60, 250),
    ("low-mid", 250, 2000),
    ("presence", 2000, 6000),
    ("air", 6000, None),
]

FLOOR_DB = -120.0


class AudioReadError(Exception):
    pass


class SilentAudio(Exception):
    pass


def db(value: float) -> float:
    return float(20 * np.log10(max(value, 10 ** (FLOOR_DB / 20))))


def load(path: str) -> tuple[np.ndarray, int]:
    """The file as float32 (frames, channels). A mono file is copied to both sides, as Live plays it."""
    import soundfile

    try:
        audio, rate = soundfile.read(path, dtype="float32", always_2d=True)
    except (RuntimeError, soundfile.LibsndfileError) as e:
        raise AudioReadError(str(e)) from e
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    return np.ascontiguousarray(audio), int(rate)


def measure(audio: np.ndarray, rate: int, sections: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Every number the checks read, for one stereo (or wider) signal."""
    if audio.size == 0 or not np.any(audio):
        raise SilentAudio("the audio is silent all the way through")

    loudness = _loudness(audio, rate)
    sample_peak = db(float(np.max(np.abs(audio))))
    rms = db(float(np.sqrt(np.mean(audio**2))))
    result: dict[str, Any] = {
        "durationSeconds": round(len(audio) / rate, 3),
        "sampleRate": rate,
        "channels": int(audio.shape[1]),
        **loudness,
        "samplePeakDbfs": round(sample_peak, 2),
        # Peak-to-loudness ratio: how much the peaks stand above the integrated loudness.
        "plrDb": round(loudness["truePeakDbtp"] - loudness["integratedLufs"], 2),
        "crestFactorDb": round(sample_peak - rms, 2),
        "clipping": clipping(audio),
        "bandsDb": bands_db(audio, rate),
    }
    if sections is not None:
        result["sections"] = section_loudness(audio, rate, sections)
    return result


def _loudness(audio: np.ndarray, rate: int) -> dict[str, float]:
    import pyebur128 as e128

    modes = (
        e128.MeasurementMode.MODE_M
        | e128.MeasurementMode.MODE_S
        | e128.MeasurementMode.MODE_I
        | e128.MeasurementMode.MODE_LRA
    )
    state = e128.R128State(audio.shape[1], rate, modes)
    hop = max(1, int(rate * HOP_SECONDS))
    # Short-term loudness sums a 3 s window each time it is read, so it is read once a second, not every hop.
    short_every = int(round(1 / HOP_SECONDS))
    max_momentary = max_short = -np.inf
    for n, start in enumerate(range(0, len(audio), hop)):
        chunk = audio[start : start + hop]
        state.add_frames(chunk.ravel(), len(chunk))
        elapsed = (start + len(chunk)) / rate
        # Windows that are not yet full read low (the meter pads with silence), so only full ones count.
        if elapsed >= 0.4:
            max_momentary = max(max_momentary, e128.get_loudness_momentary(state))
        if elapsed >= 3.0 and n % short_every == short_every - 1:
            max_short = max(max_short, e128.get_loudness_shortterm(state))
    if not np.isfinite(max_short):  # shorter than one short-term window, or it ends between reads
        max_short = e128.get_loudness_shortterm(state)
    return {
        "integratedLufs": _round_lufs(e128.get_loudness_global(state)),
        "maxShortTermLufs": _round_lufs(max_short),
        "maxMomentaryLufs": _round_lufs(max_momentary),
        "loudnessRangeLu": round(float(e128.get_loudness_range(state)), 2),
        "truePeakDbtp": round(db(true_peak(audio, rate)), 2),
    }


# The most a true peak is taken to stand above the sample peaks around it. A full-scale sine at a quarter
# of the sample rate, sampled between its peaks, reads 3 dB under its true peak; real music stays well inside 6.
MAX_OVERSHOOT = 10 ** (6 / 20)
TRUE_PEAK_BLOCK_SECONDS = 0.1
# Audio fed before a block so the meter's oversampling filter has settled (a few dozen taps).
TRUE_PEAK_PREROLL = 256


def true_peak(audio: np.ndarray, rate: int) -> float:
    """The true peak (linear), by libebur128's BS.1770 oversampling meter.

    Oversampling is the slow part of measuring, so only the blocks loud enough to hold the peak are
    oversampled: the loudest first, stopping once no block left could beat the peak found so far.
    """
    import pyebur128 as e128

    block = max(1, int(rate * TRUE_PEAK_BLOCK_SECONDS))
    n_blocks = -(-len(audio) // block)
    padded = np.zeros((n_blocks * block, audio.shape[1]), dtype=audio.dtype)
    padded[: len(audio)] = audio
    block_peaks = np.abs(padded).reshape(n_blocks, block * audio.shape[1]).max(axis=1)

    best = 0.0
    for b in np.argsort(block_peaks)[::-1]:
        if block_peaks[b] * MAX_OVERSHOOT < best:
            break
        state = e128.R128State(audio.shape[1], rate, e128.MeasurementMode.MODE_TRUE_PEAK)
        start = b * block
        if start > 0:
            # The meter starts from silence, so its first samples ring; feed them separately and ignore them.
            preroll = np.ascontiguousarray(audio[max(0, start - TRUE_PEAK_PREROLL) : start])
            state.add_frames(preroll.ravel(), len(preroll))
        part = np.ascontiguousarray(audio[start : start + block])
        state.add_frames(part.ravel(), len(part))
        best = max(best, *(e128.get_previous_true_peak(state, c) for c in range(audio.shape[1])))
    return best


def _round_lufs(value: float) -> float:
    return round(float(value), 2) if np.isfinite(value) else FLOOR_DB


def clipping(audio: np.ndarray) -> dict[str, int]:
    """Runs of CLIP_RUN or more frames in a row where any channel sits at full scale."""
    over = np.any(np.abs(audio) >= CLIP_LEVEL, axis=1).astype(np.int8)
    edges = np.diff(np.concatenate(([0], over, [0])))
    lengths = np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)
    runs = lengths[lengths >= CLIP_RUN]
    return {"runs": int(len(runs)), "longestRun": int(runs.max()) if len(runs) else 0, "clippedSamples": int(runs.sum())}


def bands_db(audio: np.ndarray, rate: int) -> dict[str, float]:
    """Each band's share of the signal's energy (Welch spectrum of the mid), in dB relative to the whole."""
    from scipy.signal import welch

    mid = (audio[:, 0] + audio[:, 1]) * 0.5 if audio.shape[1] == 2 else audio.mean(axis=1)
    # Non-overlapping segments: half the work of the default, and plenty of averages for a whole track.
    freqs, power = welch(mid, rate, nperseg=min(len(mid), 8192), noverlap=0, detrend=False)
    audible = power[freqs >= BANDS[0][1]].sum()
    out = {}
    for name, low, high in BANDS:
        mask = (freqs >= low) & (freqs < (high if high is not None else np.inf))
        share = power[mask].sum() / audible if audible > 0 else 0.0
        out[name] = round(10 * np.log10(max(share, 10 ** (FLOOR_DB / 10))), 2)
    return out


def section_loudness(audio: np.ndarray, rate: int, sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Integrated loudness of each section of the track's section grid (V1's sections)."""
    import pyebur128 as e128

    out = []
    for section in sections:
        start = max(0, int(round(float(section["start"]) * rate)))
        end = min(len(audio), int(round(float(section["end"]) * rate)))
        lufs = FLOOR_DB
        if end > start:
            state = e128.R128State(audio.shape[1], rate, e128.MeasurementMode.MODE_I)
            part = np.ascontiguousarray(audio[start:end])
            state.add_frames(part.ravel(), len(part))
            lufs = _round_lufs(e128.get_loudness_global(state))
        out.append({"label": section.get("label"), "start": section["start"], "end": section["end"], "integratedLufs": lufs})
    return out


def ffmpeg_cross_check(path: str) -> dict[str, Any] | None:
    """Integrated loudness and true peak from FFmpeg's ebur128 filter, or None when FFmpeg isn't there."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return None
    try:
        out = subprocess.run(
            [ffmpeg, "-hide_banner", "-nostats", "-i", path, "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
            capture_output=True,
            text=True,
            timeout=300,
        ).stderr
    except (subprocess.SubprocessError, OSError):
        return None
    summary = out[out.rfind("Summary:") :]
    integrated = re.search(r"I:\s+(-?[\d.]+|-inf) LUFS", summary)
    peak = re.search(r"True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS", summary)
    if not integrated or not peak:
        return None
    return {"tool": "ffmpeg ebur128", "integratedLufs": float(integrated.group(1)), "truePeakDbtp": float(peak.group(1))}
