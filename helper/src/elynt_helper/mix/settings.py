"""Checks from Live Set settings (M7; spec #44, module 5, stories 21 to 23).

Two kinds of finding come from what the Live Set says rather than what the bounce sounds like:
- risky settings, flagged at their source: a reverb or a widener on the bass, a huge EQ boost;
- do-nothing devices, flagged as tidy-ups: a compressor that never reaches its threshold, a filter left wide open.

Each is labelled "setting" (read from the Live Set only). Where a stem can confirm it, it is measured and labelled
"measured"; where the stem contradicts it (it looks bad on paper but measures fine), it goes to "checked and fine".

Stems are bounced after the Live track's devices and fader ("All Individual Tracks"), so what a device sees is
estimated from the stem peak with the fader (and a compressor's own output gain) taken back off.
"""

from __future__ import annotations

import math
import re
from typing import Any, Callable, Iterator

import numpy as np

from .measure import BANDS, AudioReadError, db, load

# A stem's peak must stay this far under a compressor's threshold for it to count as never engaging.
IDLE_MARGIN_DB = 1.0
# Without a stem, only a threshold at or above this is taken to do nothing.
TOP_THRESHOLD_DB = 0.0
# An EQ band boosting this much or more is a huge boost.
HUGE_BOOST_DB = 9.0
# A lowpass at or above this, or a highpass at or below this, is wide open.
WIDE_OPEN_LOWPASS_HZ = 18000.0
WIDE_OPEN_HIGHPASS_HZ = 30.0
# A send quieter than this is as good as off.
SEND_FLOOR_DB = -40.0
# The low end is mono below this; a bass stem whose side sits at least this far under its mid there measures mono.
MONO_BELOW_HZ = 120.0
MONO_SIDE_DB = -15.0

# Live tracks that carry the bass, by name.
BASS_TRACK = re.compile(r"bass|\bsub\b|808|reese", re.IGNORECASE)
REVERB_DEVICES = {"Reverb", "Hybrid"}
REVERB_PLUGIN = re.compile(r"verb|valhalla|\bhall\b|\bplate\b|\broom\b|shimmer|blackhole", re.IGNORECASE)
WIDENER_PLUGIN = re.compile(r"wide|stereo|imager|doubler|microshift|haas|dimension", re.IGNORECASE)
CHORUS_DEVICES = {"Chorus2", "Chorus"}

# EQ Eight band modes that have a gain (0/1 low cuts, 4 notch, 6/7 high cuts don't).
EQ8_GAIN_MODES = {2: "low shelf", 3: "bell", 5: "high shelf"}
# Auto Filter types, as Live 10 to 12 store them.
LOWPASS, HIGHPASS = 0, 1

STEPS = {"sub": "Low space", "low": "Low space", "low-mid": "Mid space", "presence": "Top space", "air": "Top space"}


def auto_filter_hz(cutoff: dict[str, Any]) -> float | None:
    """The Auto Filter's cutoff in Hz, as Live shows it.

    Live 10 and 11 store it on a MIDI-note scale (20 to 135, shown as 26.0 Hz to 19.9 kHz): Hz = 440·2^((v−69)/12).
    A Set that stores the cutoff in Hz already (its range reaches the thousands) is read as is.
    """
    value = _num(cutoff.get("value"))
    if value is None:
        return None
    top = _num(cutoff.get("max"))
    if top is not None and top > 1000:
        return value
    return 440.0 * 2 ** ((value - 69) / 12)


def settings_checks(
    live_set: dict[str, Any],
    stem_audio: Callable[[str], tuple[np.ndarray, int] | None],
    main_peak_dbfs: float | None = None,
) -> tuple[list[dict], list[dict]]:
    """Risky-setting and do-nothing findings over every Live track, and what was checked and fine.

    stem_audio gives a Live track's stem (audio, rate) by its name, or None when there is no stem.
    main_peak_dbfs is the mixdown's sample peak, which stands in for the Main track's stem.
    """
    checker = _Checker(live_set, stem_audio, main_peak_dbfs)
    for track in checker.every_track():
        checker.check_track(track)
    return checker.findings, checker.fine


class _Checker:
    def __init__(self, live_set: dict[str, Any], stem_audio, main_peak_dbfs: float | None) -> None:
        self.live_set = live_set
        self.stem_audio = stem_audio
        self.main_peak_dbfs = main_peak_dbfs
        self.findings: list[dict] = []
        self.fine: list[dict] = []
        self._peaks: dict[str, float | None] = {}
        self._low_side: dict[str, float | None] = {}
        self._ids: set[str] = set()
        tracks = [*(live_set.get("tracks") or []), *(live_set.get("returns") or [])]
        self.by_id = {t["id"]: t for t in tracks if isinstance(t.get("id"), int)}
        self.returns = live_set.get("returns") or []

    def every_track(self) -> list[dict]:
        main = self.live_set.get("main")
        return [
            *(self.live_set.get("tracks") or []),
            *self.returns,
            *([main] if isinstance(main, dict) else []),
        ]

    # --- what the stems say ------------------------------------------------------------------------

    def stem_peak(self, track: dict) -> float | None:
        """A Live track's stem sample peak in dBFS, or None without a stem."""
        name = track["name"]
        if track.get("kind") == "main":
            return self.main_peak_dbfs
        if name not in self._peaks:
            stem = self.stem_audio(name)
            self._peaks[name] = db(float(np.max(np.abs(stem[0])))) if stem is not None and stem[0].size else None
        return self._peaks[name]

    def low_side_db(self, track: dict) -> float | None:
        """Side energy against mid energy under 120 Hz in a Live track's stem, in dB. None without one."""
        name = track["name"]
        if name not in self._low_side:
            stem = self.stem_audio(name) if track.get("kind") != "main" else None
            self._low_side[name] = _low_side_db(*stem) if stem is not None else None
        return self._low_side[name]

    # --- one Live track ----------------------------------------------------------------------------

    def check_track(self, track: dict) -> None:
        bass = isinstance(track.get("name"), str) and bool(BASS_TRACK.search(track["name"])) and track.get("kind") != "main"
        for path, device in _walk(track.get("devices") or [], [track["name"]]):
            if device.get("on") is False:
                continue
            kind, kind_type = device.get("kind"), device.get("type")
            if kind_type in ("Compressor2", "GlueCompressor"):
                self.compressor(track, path, device)
            elif kind_type == "AutoFilter":
                self.auto_filter(track, path, device)
            elif kind_type == "Eq8":
                self.eq_boosts(track, path, device)
            if bass and (kind_type in REVERB_DEVICES or (kind in ("plugin", "max") and _plugin_matches(device, REVERB_PLUGIN))):
                self.bass_risk(track, path, device, "reverb")
            if bass and _is_widener(device):
                self.bass_risk(track, path, device, "widener")
        if bass:
            self.bass_sends(track)

    # --- do-nothing: compressors -------------------------------------------------------------------

    def compressor(self, track: dict, path: list[str], device: dict) -> None:
        params = device.get("parameters") or {}
        glue = device["type"] == "GlueCompressor"
        threshold = _num(_p(params, "Threshold"))
        if threshold is None:
            return
        if not glue:  # Compressor stores its threshold as linear gain
            threshold = db(threshold) if threshold > 0 else None
            if threshold is None:
                return
        ratio = _num(_p(params, "Ratio"))
        drywet = _num(_p(params, "DryWet"))
        expanding = not glue and _num(_p(params, "Model")) == 2
        values = [_v("Threshold", "dB", threshold)]
        if ratio is not None and not glue:
            values.append(_v("Ratio", ":1", ratio))
        name = device["name"]
        where = " › ".join(path)
        base = {"check": "do-nothing", "step": "Tidy-up", "space": [], "liveTrack": track["name"], "where": where, "device": name}

        if _moved(params, "Threshold", "Ratio", "DryWet"):
            return
        if drywet is not None and drywet <= 0:
            self.finding(
                {**base, "id": f"do-nothing.compressor-dry:{where}", "title": f"{name} on {track['name']} is fully dry",
                 "detail": f"Its Dry/Wet is at 0%, so none of the compressed signal is heard. Turn Dry/Wet up, or remove {name}.",
                 "values": [*values, _v("Dry/Wet", "%", 0)], "confidence": "setting"}
            )
            return
        if not glue and not expanding and ratio is not None and ratio <= 1.0:
            self.finding(
                {**base, "id": f"do-nothing.compressor-one-to-one:{where}", "title": f"{name} on {track['name']} is at 1:1",
                 "detail": f"A 1:1 ratio doesn't compress at all. Set a ratio (2:1 to 4:1 is a usual start), or remove {name}.",
                 "values": values, "confidence": "setting"}
            )
            return
        if expanding:
            return

        sidechain = device.get("sidechain") or {}
        key = self.by_id.get(sidechain.get("trackId")) if sidechain.get("on") is True and sidechain.get("kind") == "track" else None
        if sidechain.get("on") is True and key is None:
            return  # keyed from somewhere we can't measure
        if key is not None:
            peak = self.stem_peak(key)
            source = f"the {key['name']} stem that keys it"
            into = peak - _fader_db(key) if peak is not None and _fader_db(key) is not None else None
        else:
            peak = self.stem_peak(track)
            source = f"the {track['name']} stem"
            fader = _fader_db(track)
            out_gain = _num(_p(params, "Gain")) if not glue else None
            into = peak - fader - min(out_gain or 0.0, 0.0) if peak is not None and fader is not None else None

        if into is None:
            if peak is None and threshold >= TOP_THRESHOLD_DB:
                self.finding(
                    {**base, "id": f"do-nothing.compressor-idle:{where}",
                     "title": f"{name} on {track['name']} probably never compresses",
                     "detail": f"Its threshold sits at {_fmt(threshold)} dB, the top of its range, so it only acts on peaks "
                     f"above full scale. Bring the threshold down until it shows gain reduction, or remove {name}. "
                     "Bounce the Live track's stem to check it against what the track really peaks at.",
                     "values": values, "confidence": "setting"}
                )
            return

        measured = {"label": f"Peak into {name}", "unit": "dBFS", "value": round(into, 2)}
        if into < threshold - IDLE_MARGIN_DB:
            self.finding(
                {**base, "id": f"do-nothing.compressor-idle:{where}",
                 "title": f"{name} on {track['name']} never compresses",
                 "detail": f"Its threshold sits at {_fmt(threshold)} dB, but {source} peaks at about {_fmt(into)} dBFS going "
                 f"into it, {_fmt(threshold - into)} dB under. Bring the threshold down to about {_fmt(into - 6)} dB if you "
                 f"want it to work, or remove {name}.",
                 "measured": measured, "target": {"min": round(threshold, 2), "max": 0}, "values": values,
                 "confidence": "measured"}
            )
        else:
            self.add_fine(
                {"id": f"do-nothing.compressor:{where}", "check": "do-nothing",
                 "title": f"{name} on {track['name']} is working",
                 "detail": f"{source[0].upper()}{source[1:]} peaks at about {_fmt(into)} dBFS going into it, over its "
                 f"{_fmt(threshold)} dB threshold, so it compresses.",
                 "measured": measured}
            )

    # --- do-nothing: filters left wide open ---------------------------------------------------------

    def auto_filter(self, track: dict, path: list[str], device: dict) -> None:
        params = device.get("parameters") or {}
        cutoff = params.get("Cutoff")
        if not isinstance(cutoff, dict) or _moved(params, "Cutoff"):
            return
        hz = auto_filter_hz(cutoff)
        filter_type = _num(_p(params, "FilterType"))
        if filter_type is None:
            filter_type = _num(_p(params, "LegacyFilterType"))
        if hz is None or filter_type is None:
            return
        lfo_on = _p(params, "Lfo/IsOn") is not False
        moving = (lfo_on and (_num(_p(params, "LfoAmount")) or 0) > 0) or any(
            (_num(_p(params, name)) or 0) != 0 for name in ("EnvelopeAmount", "ModHub")
        )
        coloured = (_num(_p(params, "Drive")) or 0) > 0 or _p(params, "SideChain/OnOff") is True
        if moving or coloured or _moved(params, "FilterType", "LfoAmount", "Drive"):
            return

        if filter_type == LOWPASS and hz >= WIDE_OPEN_LOWPASS_HZ:
            kind, why = "lowpass", "it lets the whole spectrum through"
        elif filter_type == HIGHPASS and hz <= WIDE_OPEN_HIGHPASS_HZ:
            kind, why = "highpass", "it only touches rumble under it"
        else:
            return
        name, where = device["name"], " › ".join(path)
        self.finding(
            {"check": "do-nothing", "step": "Tidy-up", "space": [], "liveTrack": track["name"], "where": where,
             "device": name, "id": f"do-nothing.filter-open:{where}",
             "title": f"{name} on {track['name']} is left wide open",
             "detail": f"It is a {kind} at {_hz(hz)}, with nothing moving or automating it, so {why}. Remove it, or set "
             "the cutoff where you want it to cut.",
             "values": [_v("Cutoff", "Hz", round(hz, 1))], "confidence": "setting"}
        )

    # --- risky: huge EQ boosts ---------------------------------------------------------------------

    def eq_boosts(self, track: dict, path: list[str], device: dict) -> None:
        params = device.get("parameters") or {}
        scale = _num(_p(params, "Scale"))
        scale = 1.0 if scale is None else scale
        name, where = device["name"], " › ".join(path)
        for band in range(8):
            prefix = f"Bands.{band}/ParameterA/"
            if _p(params, prefix + "IsOn") is not True or _moved(params, prefix + "Gain", prefix + "Freq", "Scale"):
                continue
            mode = _num(_p(params, prefix + "Mode"))
            gain_db, freq = _num(_p(params, prefix + "Gain")), _num(_p(params, prefix + "Freq"))
            if mode not in EQ8_GAIN_MODES or gain_db is None or freq is None:
                continue
            boost = gain_db * scale
            if boost < HUGE_BOOST_DB:
                continue
            space_band = _band_of(freq)
            q = _num(_p(params, prefix + "Q"))
            values = [_v("Band", "", band + 1), _v("Frequency", "Hz", round(freq, 1)), _v("Gain", "dB", round(boost, 2))]
            if q is not None:
                values.append(_v("Q", "", round(q, 2)))
            self.finding(
                {"check": "risky-settings", "step": STEPS[space_band], "space": [f"{space_band}-mid", f"{space_band}-side"],
                 "liveTrack": track["name"], "where": f"{where} › band {band + 1}", "device": name,
                 "id": f"risky-settings.eq-boost:{where}:{band + 1}",
                 "title": f"A huge {_fmt(boost)} dB boost on {track['name']}",
                 "detail": f"{name} band {band + 1} ({EQ8_GAIN_MODES[int(mode)]}) boosts {_hz(freq)} by {_fmt(boost)} dB. "
                 "Boosts this big push that space into everything around it and eat headroom. Try cutting what's "
                 "masking it on other Live tracks, or a different sound, and keep the boost under about 6 dB.",
                 "values": values, "confidence": "setting"}
            )

    # --- risky: reverb or width on the bass ---------------------------------------------------------

    def bass_risk(self, track: dict, path: list[str], device: dict, what: str, via: str | None = None) -> None:
        name = device["name"]
        where = " › ".join(path)
        values: list[dict] = []
        if device.get("type") == "StereoGain":
            width = _num(_p(device.get("parameters") or {}, "StereoWidth"))
            if width is not None:
                values.append(_v("Width", "%", round(width * 100)))
        if what == "reverb":
            title = f"Reverb on {track['name']}" + (f" through {via}" if via else "")
            harm = "Reverb on the bass smears the low end and spreads it into the sides, where it fights the kick and " \
                   "falls apart in mono."
            move = "Take it off, or put a low cut at about 200 Hz before the reverb so only the bass's upper harmonics get space."
        else:
            title = f"A widener on {track['name']}"
            harm = "Widening the bass puts low end in the sides, which club systems sum to mono and phones lose."
            move = "Set its width back to 100%, or turn on Bass Mono (about 120 Hz) in a Utility after it."
        base = {"check": "risky-settings", "step": "Low space", "space": ["sub-side", "low-side"],
                "liveTrack": track["name"], "where": where, "device": name, "id": f"risky-settings.bass-{what}:{where}"}

        side = self.low_side_db(track)
        if side is None:
            self.finding({**base, "title": title, "detail": f"{name} is on {where}. {harm} {move}",
                          "values": values, "confidence": "setting"})
            return
        measured = {"label": "Side vs mid under 120 Hz", "unit": "dB", "value": round(side, 2)}
        if side > MONO_SIDE_DB:
            self.finding({**base, "title": title,
                          "detail": f"{name} is on {where}, and the {track['name']} stem has side energy only "
                          f"{_fmt(-side)} dB under its mid below 120 Hz. {harm} {move}",
                          "measured": measured, "target": {"min": -120, "max": MONO_SIDE_DB}, "values": values,
                          "confidence": "measured"})
        else:
            self.add_fine({"id": base["id"], "check": "risky-settings",
                           "title": f"{title} measures fine",
                           "detail": f"{name} on {where} looks risky on paper, but the {track['name']} stem stays mono "
                           f"under 120 Hz (side {_fmt(-side)} dB under mid).",
                           "measured": measured, "target": {"min": -120, "max": MONO_SIDE_DB}})

    def bass_sends(self, track: dict) -> None:
        for send in (track.get("mixer") or {}).get("sends") or []:
            level = send.get("db")
            if send.get("active") is False or not isinstance(level, (int, float)) or level <= SEND_FLOOR_DB:
                continue
            target = self.by_id.get(send.get("returnId"))
            if target is None:
                continue
            for path, device in _walk(target.get("devices") or [], [target["name"]]):
                if device.get("on") is False:
                    continue
                if device.get("type") in REVERB_DEVICES or (
                    device.get("kind") in ("plugin", "max") and _plugin_matches(device, REVERB_PLUGIN)
                ):
                    self.bass_risk(track, [track["name"], f"send to {path[0]}", *path[1:]], device, "reverb", via=f"its send to {target['name']} ({_fmt(level)} dB)")
                    break

    # --- recording -----------------------------------------------------------------------------------

    def _unique(self, finding_id: str) -> str:
        unique, n = finding_id, 2
        while unique in self._ids:
            unique, n = f"{finding_id}#{n}", n + 1
        self._ids.add(unique)
        return unique

    def finding(self, finding: dict) -> None:
        self.findings.append({**finding, "id": self._unique(finding["id"])})

    def add_fine(self, fine: dict) -> None:
        self.fine.append({**fine, "id": self._unique(fine["id"])})


# --- helpers ---------------------------------------------------------------------------------------


def _walk(devices: list[dict], path: list[str]) -> Iterator[tuple[list[str], dict]]:
    """Every device in a chain, racks included, with its path from the Live track. A rack that is off hides its chains."""
    for device in devices:
        here = [*path, device.get("name") or "unknown"]
        yield here, device
        if device.get("on") is False:
            continue
        for branch in [*(device.get("branches") or []), *(device.get("returnBranches") or [])]:
            yield from _walk(branch.get("devices") or [], here)


def _p(params: dict, name: str) -> Any:
    parameter = params.get(name)
    return parameter.get("value") if isinstance(parameter, dict) else None


def _moved(params: dict, *names: str) -> bool:
    """Whether any of these parameters is automated or on a macro, so its stored value isn't what plays."""
    return any(
        isinstance(params.get(n), dict) and (params[n].get("automated") or params[n].get("mapped")) for n in names
    )


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def _fader_db(track: dict) -> float | None:
    """The Live track's fader in dB: 0 when unknown (taken as unity), None when it is all the way down."""
    level = (track.get("mixer") or {}).get("volumeDb")
    if level == "-inf":
        return None
    return float(level) if isinstance(level, (int, float)) and not isinstance(level, bool) else 0.0


def _plugin_matches(device: dict, pattern: re.Pattern) -> bool:
    names = [device.get("name"), (device.get("plugin") or {}).get("name")]
    return any(isinstance(n, str) and pattern.search(n) for n in names)


def _is_widener(device: dict) -> bool:
    if device.get("type") == "StereoGain":
        params = device.get("parameters") or {}
        width = _num(_p(params, "StereoWidth"))
        bass_mono = _p(params, "BassMono") is True and (_num(_p(params, "BassMonoFrequency")) or 0) >= 100
        return width is not None and width > 1.0 + 1e-6 and not bass_mono
    if device.get("type") in CHORUS_DEVICES:
        return True
    return device.get("kind") in ("plugin", "max") and _plugin_matches(device, WIDENER_PLUGIN)


def _band_of(freq: float) -> str:
    for name, _low, high in BANDS:
        if high is None or freq < high:
            return name
    return BANDS[-1][0]


def _low_side_db(audio: np.ndarray, rate: int) -> float | None:
    """Side energy against mid energy under 120 Hz, in dB. None when there is no low end to judge."""
    if audio.ndim != 2 or audio.shape[1] < 2 or len(audio) == 0:
        return None
    mid = (audio[:, 0] + audio[:, 1]) / 2
    side = (audio[:, 0] - audio[:, 1]) / 2
    freqs = np.fft.rfftfreq(len(mid), 1 / rate)
    low = freqs < MONO_BELOW_HZ
    mid_energy = float(np.sum(np.abs(np.fft.rfft(mid))[low] ** 2))
    side_energy = float(np.sum(np.abs(np.fft.rfft(side))[low] ** 2))
    if mid_energy + side_energy < 1e-12 * len(mid):
        return None
    if side_energy <= 0:
        return -120.0
    if mid_energy <= 0:
        return 120.0
    return max(-120.0, 10 * math.log10(side_energy / mid_energy))


def _v(label: str, unit: str, value: float) -> dict:
    return {"label": label, "unit": unit, "value": round(value, 2) if isinstance(value, float) else value}


def _fmt(value: float) -> str:
    return f"{value:.1f}".replace("-", "−")


def _hz(hz: float) -> str:
    return f"{hz / 1000:.1f} kHz" if hz >= 1000 else f"{hz:.0f} Hz"


def stem_loader(paths: dict[str, str]) -> Callable[[str], tuple[np.ndarray, int] | None]:
    """Loads a Live track's stem once, on first use. A stem that can't be read counts as no stem."""
    cache: dict[str, tuple[np.ndarray, int] | None] = {}

    def get(live_track: str) -> tuple[np.ndarray, int] | None:
        if live_track not in cache:
            path = paths.get(live_track)
            try:
                cache[live_track] = load(path) if path else None
            except AudioReadError:
                cache[live_track] = None
        return cache[live_track]

    return get
