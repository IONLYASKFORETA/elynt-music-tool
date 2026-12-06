"""Checks from Live Set settings (M7), tested at the spec's one seam: the helper's `mix.analyze` call.

Risky settings are flagged at their source (a reverb or widener on the bass, a huge EQ boost). Do-nothing devices
are tidy-ups (a compressor whose threshold sits above the Live track's peaks, a filter left wide open). Settings
that look bad on paper but measure fine go to "checked and fine". Each finding says "setting" (from the Live Set
only) or "measured" (a stem confirms it).

Sample projects from Aden's PC aren't reachable here, so the Live Sets are built by hand in the shape of the
Live 10, 11 and 12 fixtures next to these tests, and the stems are synthetic, with planted problems.
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile

from elynt_helper.mix.settings import auto_filter_hz
from elynt_helper.server import handle_line

RATE = 48000
FIXTURES = Path(__file__).parent / "fixtures" / "live-sets"

CREATORS = {10: ("10.0_377", "Ableton Live 10.1.30"), 11: ("11.0_433", "Ableton Live 11.1.5"), 12: ("12.0_12117", "Ableton Live 12.1.5")}


# --- building a Live Set ---------------------------------------------------------------------------


def param(tag: str, value, automation_id: int | None = None, macro: int | None = None) -> str:
    """A parameter; automation_id gives it an AutomationTarget, macro maps it to that rack macro (as Live writes it)."""
    text = str(value).lower() if isinstance(value, bool) else repr(float(value))
    target = f'<AutomationTarget Id="{automation_id}"><LockEnvelope Value="0" /></AutomationTarget>' if automation_id else ""
    mapping = (
        f'<KeyMidi><IsNote Value="false" /><Channel Value="16" /><NoteOrController Value="{macro}" /></KeyMidi>'
        if macro is not None
        else ""
    )
    return f'<{tag}><LomId Value="0" />{mapping}<Manual Value="{text}" />{target}</{tag}>'


def gain(db: float) -> float:
    return 10 ** (db / 20)


def compressor(threshold_db: float, ratio: float = 4, *, drywet: float = 1, out_gain: float = 0, key: int | None = None) -> str:
    sidechain = ""
    if key is not None:
        sidechain = (
            "<SideChain>" + param("OnOff", True)
            + f'<RoutedInput><Routable><Target Value="AudioIn/Track.{key}/PostFxOut" /></Routable></RoutedInput></SideChain>'
        )
    return (
        '<Compressor2 Id="0">' + param("On", True) + '<UserName Value="" />'
        + param("Threshold", gain(threshold_db)) + param("Ratio", ratio) + param("Gain", out_gain)
        + param("DryWet", drywet) + param("Model", 0) + sidechain + "</Compressor2>"
    )


def glue(threshold_db: float) -> str:
    return (
        '<GlueCompressor Id="0">' + param("On", True) + '<UserName Value="" />'
        + param("Threshold", threshold_db) + param("Ratio", 1) + param("Makeup", 0) + param("DryWet", 1)
        + "</GlueCompressor>"
    )


def eq8(freq: float, gain_db: float, mode: int = 3, on: bool = True, scale: float = 1) -> str:
    return (
        '<Eq8 Id="0">' + param("On", True) + '<UserName Value="" />' + param("Scale", scale)
        + "<Bands.0><ParameterA>" + param("IsOn", on) + param("Mode", mode) + param("Freq", freq)
        + param("Gain", gain_db) + param("Q", 0.71) + "</ParameterA></Bands.0></Eq8>"
    )


def reverb() -> str:
    return '<Reverb Id="0">' + param("On", True) + '<UserName Value="" />' + param("DecayTime", 2400) + "</Reverb>"


def utility(width: float, bass_mono: bool = False) -> str:
    return (
        '<StereoGain Id="0">' + param("On", True) + '<UserName Value="" />' + param("StereoWidth", width)
        + param("BassMono", bass_mono) + param("BassMonoFrequency", 120) + "</StereoGain>"
    )


def auto_filter(cutoff: float, filter_type: int = 0, lfo: float = 0, automation_id: int | None = None, macro: int | None = None) -> str:
    return (
        '<AutoFilter Id="0">' + param("On", True) + '<UserName Value="" />' + param("FilterType", filter_type)
        + param("Cutoff", cutoff, automation_id, macro) + param("Resonance", 0.2) + param("Drive", 0)
        + param("LfoAmount", lfo) + "<Lfo>" + param("IsOn", True) + "</Lfo>" + "</AutoFilter>"
    )


def track(track_id: int, name: str, devices: str = "", volume_db: float = 0, sends: list[float] | None = None, tag: str = "AudioTrack") -> str:
    send_xml = "".join(
        f'<TrackSendHolder Id="{i}"><Send><Manual Value="{gain(db)!r}" /></Send><Active Value="true" /></TrackSendHolder>'
        for i, db in enumerate(sends or [])
    )
    return (
        f'<{tag} Id="{track_id}"><Name><EffectiveName Value="{name}" /><UserName Value="{name}" /></Name>'
        '<TrackGroupId Value="-1" /><DeviceChain>'
        '<AudioOutputRouting><Target Value="AudioOut/Master" /></AudioOutputRouting>'
        f'<Mixer><Sends>{send_xml}</Sends><Speaker><Manual Value="true" /></Speaker>'
        f'<Volume><Manual Value="{gain(volume_db)!r}" /></Volume></Mixer>'
        f"<DeviceChain><Devices>{devices}</Devices></DeviceChain></DeviceChain></{tag}>"
    )


def live_set_xml(version: int, tracks: list[str], returns: list[str] | None = None, automated: list[int] | None = None) -> str:
    minor, creator = CREATORS[version]
    main_tag = "MainTrack" if version >= 12 else "MasterTrack"
    envelopes = "".join(
        f'<AutomationEnvelope Id="{i}"><EnvelopeTarget><PointeeId Value="{pointee}" /></EnvelopeTarget></AutomationEnvelope>'
        for i, pointee in enumerate(automated or [])
    )
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><Ableton MajorVersion="5" MinorVersion="{minor}" Creator="{creator}">'
        f"<LiveSet><Tracks>{''.join(tracks)}{''.join(returns or [])}</Tracks>"
        f'<{main_tag}><Name><EffectiveName Value="Main" /></Name><AutomationEnvelopes><Envelopes>{envelopes}'
        f"</Envelopes></AutomationEnvelopes><DeviceChain><Mixer /></DeviceChain></{main_tag}></LiveSet></Ableton>"
    )


# --- building the bounces ----------------------------------------------------------------------------


def tone(peak_dbfs: float, freq: float = 110.0, seconds: float = 2.0, side_db: float | None = None) -> np.ndarray:
    """A stereo tone peaking at peak_dbfs. With side_db, the right side is shifted so side energy sits there."""
    t = np.arange(int(seconds * RATE)) / RATE
    mid = np.sin(2 * np.pi * freq * t)
    side = np.zeros_like(mid) if side_db is None else gain(side_db) * np.sin(2 * np.pi * freq * t + np.pi / 2)
    audio = np.stack([mid + side, mid - side], axis=1)
    return audio / np.max(np.abs(audio)) * gain(peak_dbfs)


def analyze(tmp_path: Path, xml: str, stems: dict[str, np.ndarray] | None = None) -> dict:
    live_set = tmp_path / "Superfly.als"
    live_set.write_bytes(gzip.compress(xml.encode()))
    folder = tmp_path / "Elynt Bounces"
    folder.mkdir(exist_ok=True)
    soundfile.write(folder / "Superfly Main.wav", tone(-4.5, 997).astype(np.float32), RATE, subtype="FLOAT")
    stem_list = []
    for name, audio in (stems or {}).items():
        file = f"Superfly {name}.wav"
        soundfile.write(folder / file, audio.astype(np.float32), RATE, subtype="FLOAT")
        stem_list.append({"file": file, "liveTrack": name})
    request = {
        "liveSetPath": str(live_set),
        "bouncesFolder": str(folder),
        "mixdown": "Superfly Main.wav",
        "references": [],
        "targets": {"mixPeakDbtp": {"min": -6, "max": -3}},
        "stems": stem_list,
    }
    response = handle_line(json.dumps({"id": 1, "method": "mix.analyze", "params": request}))
    assert "error" not in response, response
    return response["result"]


def findings(result: dict, check: str) -> list[dict]:
    return [f for f in result["findings"] if f["check"] == check]


def fine(result: dict, check: str) -> list[dict]:
    return [f for f in result["fine"] if f["check"] == check]


VERSIONS = [10, 11, 12]


# --- do-nothing: compressors -------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_a_compressor_that_never_engages_is_a_tidy_up_measured_from_the_stem(tmp_path, version):
    # Planted problem: the Pad peaks at −12 dBFS, its Compressor's threshold sits at −6 dB.
    xml = live_set_xml(version, [track(1, "Pad", compressor(-6))])
    result = analyze(tmp_path, xml, {"Pad": tone(-12, 440)})
    [idle] = findings(result, "do-nothing")
    assert idle["step"] == "Tidy-up"
    assert idle["liveTrack"] == "Pad"
    assert idle["device"] == "Compressor"
    assert idle["where"] == "Pad › Compressor"
    assert idle["confidence"] == "measured"
    assert idle["measured"]["value"] == pytest.approx(-12, abs=0.2)
    assert {"label": "Threshold", "unit": "dB", "value": pytest.approx(-6, abs=0.01)} in idle["values"]
    assert "never" in idle["title"].lower()


@pytest.mark.parametrize("version", VERSIONS)
def test_a_working_compressor_is_no_finding_and_is_listed_as_checked_and_fine(tmp_path, version):
    xml = live_set_xml(version, [track(1, "Pad", compressor(-20))])
    result = analyze(tmp_path, xml, {"Pad": tone(-12, 440)})
    assert findings(result, "do-nothing") == []
    [ok] = fine(result, "do-nothing")
    assert ok["title"].startswith("Compressor on Pad")


def test_the_fader_is_taken_off_the_stem_peak_to_find_what_the_compressor_sees(tmp_path):
    # The stem is bounced after the fader: −12 dBFS out of a −10 dB fader means about −2 dB into the Compressor.
    xml = live_set_xml(12, [track(1, "Pad", compressor(-6), volume_db=-10)])
    result = analyze(tmp_path, xml, {"Pad": tone(-12, 440)})
    assert findings(result, "do-nothing") == []


def test_a_sidechained_compressor_is_judged_on_its_key_tracks_stem(tmp_path):
    # Bass is keyed from Kick: the Kick peaks at −3 dBFS, over the −15 dB threshold, so it ducks.
    xml = live_set_xml(12, [track(8, "Kick"), track(9, "Bass", compressor(-15, key=8))])
    result = analyze(tmp_path, xml, {"Kick": tone(-3, 60), "Bass": tone(-24, 55)})
    assert findings(result, "do-nothing") == []
    # A quiet Kick never reaches it.
    result = analyze(tmp_path, xml, {"Kick": tone(-30, 60), "Bass": tone(-6, 55)})
    [idle] = findings(result, "do-nothing")
    assert "Kick" in idle["detail"]


def test_a_glue_compressor_above_the_peaks_is_a_tidy_up(tmp_path):
    xml = live_set_xml(10, [track(1, "Drums", glue(-2))])
    [idle] = findings(analyze(tmp_path, xml, {"Drums": tone(-10, 200)}), "do-nothing")
    assert idle["device"] == "Glue Compressor"


def test_a_compressor_whose_threshold_is_on_a_macro_is_not_judged_on_its_stored_value(tmp_path):
    mapped = compressor(-6).replace(param("Threshold", gain(-6)), param("Threshold", gain(-6), macro=0))
    xml = live_set_xml(12, [track(1, "Pad", mapped)])
    assert findings(analyze(tmp_path, xml, {"Pad": tone(-12, 440)}), "do-nothing") == []


def test_without_a_stem_only_a_threshold_at_the_top_is_flagged_from_settings(tmp_path):
    xml = live_set_xml(11, [track(1, "Pad", compressor(0)), track(2, "Keys", compressor(-20))])
    result = analyze(tmp_path, xml)
    [idle] = findings(result, "do-nothing")
    assert idle["liveTrack"] == "Pad"
    assert idle["confidence"] == "setting"


def test_a_threshold_at_the_top_that_the_stem_still_reaches_is_checked_and_fine(tmp_path):
    # Looks idle on paper (0 dB threshold), but the float stem peaks at +2 dBFS, so it works.
    xml = live_set_xml(12, [track(1, "Pad", compressor(0))])
    result = analyze(tmp_path, xml, {"Pad": tone(2, 440)})
    assert findings(result, "do-nothing") == []
    assert len(fine(result, "do-nothing")) == 1


def test_a_compressor_at_one_to_one_or_fully_dry_does_nothing(tmp_path):
    xml = live_set_xml(12, [track(1, "Pad", compressor(-30, ratio=1)), track(2, "Keys", compressor(-30, drywet=0))])
    result = analyze(tmp_path, xml, {"Pad": tone(-6), "Keys": tone(-6)})
    idle = findings(result, "do-nothing")
    assert sorted(f["liveTrack"] for f in idle) == ["Keys", "Pad"]
    assert all(f["confidence"] == "setting" for f in idle)


# --- do-nothing: filters left wide open ------------------------------------------------------------


def test_the_auto_filter_cutoff_maps_to_hz_like_live_shows_it():
    # Live 10/11 Auto Filter stores the cutoff on a MIDI-note scale (20 to 135); Live shows 26.0 Hz to 19.9 kHz.
    assert auto_filter_hz({"value": 20.0, "min": 20.0, "max": 135.0}) == pytest.approx(26.0, abs=0.05)
    assert auto_filter_hz({"value": 135.0, "min": 20.0, "max": 135.0}) == pytest.approx(19912, abs=1)
    assert auto_filter_hz({"value": 69.0, "min": 20.0, "max": 135.0}) == pytest.approx(440.0)
    # A Set that stores the cutoff in Hz already (range up in the thousands) is read as is.
    assert auto_filter_hz({"value": 1000.0, "min": 20.0, "max": 20000.0}) == pytest.approx(1000.0)


@pytest.mark.parametrize("version", VERSIONS)
def test_a_lowpass_left_wide_open_is_a_tidy_up_from_settings(tmp_path, version):
    xml = live_set_xml(version, [track(1, "Lead", auto_filter(135))])
    [idle] = findings(analyze(tmp_path, xml), "do-nothing")
    assert idle["device"] == "Auto Filter"
    assert idle["confidence"] == "setting"
    assert idle["step"] == "Tidy-up"
    assert "19.9 kHz" in idle["detail"]


def test_a_filter_that_is_cutting_moving_or_automated_is_not_flagged(tmp_path):
    xml = live_set_xml(
        12,
        [
            track(1, "Lead", auto_filter(100)),  # about 2.6 kHz: cutting
            track(2, "Pad", auto_filter(135, lfo=10)),  # the LFO sweeps it
            track(3, "Keys", auto_filter(135, automation_id=4242)),  # automated for a build
            track(4, "Vox", auto_filter(135, macro=2)),  # on a rack macro
        ],
        automated=[4242],
    )
    assert findings(analyze(tmp_path, xml), "do-nothing") == []


def test_a_highpass_at_the_bottom_is_a_tidy_up(tmp_path):
    xml = live_set_xml(11, [track(1, "Pad", auto_filter(20, filter_type=1))])
    [idle] = findings(analyze(tmp_path, xml), "do-nothing")
    assert "26 Hz" in idle["detail"]


# --- risky settings ---------------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_a_reverb_on_the_bass_is_risky_from_settings(tmp_path, version):
    xml = live_set_xml(version, [track(1, "Bass", reverb())])
    [risky] = findings(analyze(tmp_path, xml), "risky-settings")
    assert risky["liveTrack"] == "Bass"
    assert risky["device"] == "Reverb"
    assert risky["step"] == "Low space"
    assert risky["space"] == ["sub-side", "low-side"]
    assert risky["confidence"] == "setting"


def test_a_reverb_on_the_bass_with_a_wide_low_end_stem_is_measured(tmp_path):
    xml = live_set_xml(12, [track(1, "Sub Bass", reverb())])
    [risky] = findings(analyze(tmp_path, xml, {"Sub Bass": tone(-6, 50, side_db=-3)}), "risky-settings")
    assert risky["confidence"] == "measured"
    assert risky["measured"]["unit"] == "dB"
    assert risky["measured"]["value"] == pytest.approx(-3, abs=0.5)


def test_a_reverb_on_the_bass_that_measures_mono_is_checked_and_fine(tmp_path):
    xml = live_set_xml(12, [track(1, "Bass", reverb())])
    result = analyze(tmp_path, xml, {"Bass": tone(-6, 50)})
    assert findings(result, "risky-settings") == []
    [ok] = fine(result, "risky-settings")
    assert "Bass" in ok["title"]


def test_a_bass_sent_to_a_reverb_return_is_risky(tmp_path):
    xml = live_set_xml(
        11,
        [track(1, "808", sends=[-12]), track(2, "Pad", sends=[-6])],
        returns=[track(5, "A-Reverb", reverb(), tag="ReturnTrack")],
    )
    [risky] = findings(analyze(tmp_path, xml), "risky-settings")
    assert risky["liveTrack"] == "808"
    assert "A-Reverb" in risky["where"]


def test_a_widener_on_the_bass_is_risky_unless_bass_mono_keeps_the_low_end_mono(tmp_path):
    xml = live_set_xml(12, [track(1, "Bass", utility(2.0)), track(2, "Reese", utility(2.0, bass_mono=True))])
    result = analyze(tmp_path, xml)
    [risky] = findings(result, "risky-settings")
    assert risky["liveTrack"] == "Bass"
    assert risky["device"] == "Utility"
    assert {"label": "Width", "unit": "%", "value": 200} in risky["values"]


def test_effects_on_other_tracks_are_not_bass_risks(tmp_path):
    xml = live_set_xml(12, [track(1, "Pad", reverb() + utility(2.0)), track(2, "Subtle Keys", reverb())])
    assert findings(analyze(tmp_path, xml), "risky-settings") == []


@pytest.mark.parametrize("version", VERSIONS)
def test_a_huge_eq_boost_is_risky_in_its_space(tmp_path, version):
    xml = live_set_xml(version, [track(1, "Lead", eq8(3000, 12))])
    [risky] = findings(analyze(tmp_path, xml), "risky-settings")
    assert risky["device"] == "EQ Eight"
    assert risky["step"] == "Top space"
    assert risky["space"] == ["presence-mid", "presence-side"]
    assert {"label": "Gain", "unit": "dB", "value": 12} in risky["values"]
    assert {"label": "Frequency", "unit": "Hz", "value": 3000} in risky["values"]


def test_small_switched_off_or_cutting_eq_bands_are_not_risky(tmp_path):
    xml = live_set_xml(
        12,
        [
            track(1, "Lead", eq8(3000, 3)),
            track(2, "Pad", eq8(3000, 12, on=False)),
            track(3, "Keys", eq8(3000, 12, mode=0)),  # a low cut has no gain
            track(4, "Vox", eq8(3000, 12, scale=0.5)),  # Scale halves it to +6 dB
        ],
    )
    assert findings(analyze(tmp_path, xml), "risky-settings") == []


# --- the fixtures -----------------------------------------------------------------------------------


def test_the_live_10_fixture_has_nothing_risky_or_idle_without_stems(tmp_path):
    # Its Glue Compressor sits at −18 dB, keyed from Kick: with no stems, nothing says it never engages.
    result = analyze(tmp_path, (FIXTURES / "live-10.als.xml").read_text())
    assert findings(result, "do-nothing") == [] and findings(result, "risky-settings") == []


def test_the_live_12_fixture_flags_the_bass_sent_to_hybrid_reverb(tmp_path):
    result = analyze(tmp_path, (FIXTURES / "live-12.als.xml").read_text())
    [risky] = findings(result, "risky-settings")
    assert risky["liveTrack"] == "Bass"
    assert risky["where"] == "Bass › send to A-Reverb › Hybrid Reverb"


def test_the_real_live_11_set_runs_through_the_settings_checks(tmp_path):
    xml = gzip.decompress((FIXTURES / "pyableton-test-live-11.1.5.als").read_bytes()).decode()
    result = analyze(tmp_path, xml)
    # The Bass track carries a Reverb ("Ambience Medium") inside its Instrument Rack.
    assert any(f["liveTrack"] == "Bass" and f["device"] == "Ambience Medium" for f in findings(result, "risky-settings"))


# --- the stems in the request ------------------------------------------------------------------------


def test_stems_must_be_a_list_of_file_and_live_track(tmp_path):
    analyze(tmp_path, live_set_xml(12, [track(1, "Pad")]))
    request = {
        "liveSetPath": str(tmp_path / "Superfly.als"), "bouncesFolder": str(tmp_path / "Elynt Bounces"),
        "mixdown": "Superfly Main.wav", "stems": [{"file": 3}],
    }
    response = handle_line(json.dumps({"id": 1, "method": "mix.analyze", "params": request}))
    assert response["error"]["code"] == "bad_request"


def test_a_stem_that_has_gone_falls_back_to_the_settings(tmp_path):
    xml = live_set_xml(12, [track(1, "Pad", compressor(0))])
    assert findings(analyze(tmp_path, xml, {"Pad": tone(-12, 440)}), "do-nothing")[0]["confidence"] == "measured"
    (tmp_path / "Elynt Bounces" / "Superfly Pad.wav").unlink()
    request = {
        "liveSetPath": str(tmp_path / "Superfly.als"), "bouncesFolder": str(tmp_path / "Elynt Bounces"),
        "mixdown": "Superfly Main.wav", "stems": [{"file": "Superfly Pad.wav", "liveTrack": "Pad"}],
    }
    response = handle_line(json.dumps({"id": 1, "method": "mix.analyze", "params": request}))
    [idle] = findings(response["result"], "do-nothing")
    assert idle["confidence"] == "setting"
