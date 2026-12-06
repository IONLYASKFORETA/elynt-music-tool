"""The measurement engine and the headroom check (M4), tested at the one seam the spec names:
the helper's `mix.analyze` call. A Live Set, a bounce folder, references and the track's targets go in;
measurements, findings and the "checked and fine" list come out.

The conformance cases are the stereo signals from EBU Tech 3341 (loudness, true peak) and EBU Tech 3342
(loudness range), generated here, bounced as 32-bit float WAVs and measured through the call.
Tolerances are the spec's: ±0.1 LU, true peak +0.2/−0.4 dB.
"""

from __future__ import annotations

import gzip
import json
import shutil
from pathlib import Path

import numpy as np
import pytest
import soundfile

from elynt_helper.server import handle_line

FIXTURES = Path(__file__).parent / "fixtures" / "live-sets"
RATE = 48000
MIX_PEAKS = {"min": -6, "max": -3}


# --- building a project on disk -----------------------------------------------------------------


def sine(dbfs: float, seconds: float, freq: float = 1000.0, phase_deg: float = 0.0, rate: int = RATE) -> np.ndarray:
    t = np.arange(int(round(seconds * rate))) / rate
    return 10 ** (dbfs / 20) * np.sin(2 * np.pi * freq * t + np.radians(phase_deg))


def stereo(*parts: np.ndarray) -> np.ndarray:
    mono = np.concatenate(parts)
    return np.stack([mono, mono], axis=1)


def live_set(tmp_path: Path, limiter_on_main: bool = True) -> Path:
    """The hand-made Live 12 Set, gzipped as Live saves it. Its Main track has a Limiter (ceiling −0.3 dB)."""
    xml = (FIXTURES / "live-12.als.xml").read_text()
    if not limiter_on_main:
        start = xml.index("<Limiter ")
        end = xml.index("</Limiter>") + len("</Limiter>")
        xml = xml[:start] + xml[end:]
    path = tmp_path / "Superfly.als"
    path.write_bytes(gzip.compress(xml.encode()))
    return path


def bounce(tmp_path: Path, file: str, audio: np.ndarray, rate: int = RATE) -> Path:
    folder = tmp_path / "Elynt Bounces"
    folder.mkdir(exist_ok=True)
    soundfile.write(folder / file, audio.astype(np.float32), rate, subtype="FLOAT")
    return folder


def analyze(params: dict) -> dict:
    response = handle_line(json.dumps({"id": 1, "method": "mix.analyze", "params": params}))
    assert "error" not in response, response
    return response["result"]


def analyze_mix(tmp_path: Path, audio: np.ndarray, *, limiter_on_main: bool = False, rate: int = RATE, **extra) -> dict:
    folder = bounce(tmp_path, "Superfly Main.wav", audio, rate)
    return analyze(
        {
            "liveSetPath": str(live_set(tmp_path, limiter_on_main)),
            "bouncesFolder": str(folder),
            "mixdown": "Superfly Main.wav",
            "references": [],
            "targets": {"mixPeakDbtp": MIX_PEAKS},
            **extra,
        }
    )


def measured(tmp_path: Path, audio: np.ndarray, rate: int = RATE) -> dict:
    return analyze_mix(tmp_path, audio, rate=rate)["mixdown"]


# --- EBU Tech 3341: loudness ---------------------------------------------------------------------


def test_3341_case_1_a_stereo_sine_at_minus_23_dbfs_reads_minus_23_lufs(tmp_path):
    m = measured(tmp_path, stereo(sine(-23, 20)))
    assert m["integratedLufs"] == pytest.approx(-23.0, abs=0.1)
    assert m["maxShortTermLufs"] == pytest.approx(-23.0, abs=0.1)
    assert m["maxMomentaryLufs"] == pytest.approx(-23.0, abs=0.1)


def test_3341_case_2_a_stereo_sine_at_minus_33_dbfs_reads_minus_33_lufs(tmp_path):
    assert measured(tmp_path, stereo(sine(-33, 20)))["integratedLufs"] == pytest.approx(-33.0, abs=0.1)


def test_3341_case_3_quiet_parts_are_gated_out(tmp_path):
    audio = stereo(sine(-36, 10), sine(-23, 60), sine(-36, 10))
    assert measured(tmp_path, audio)["integratedLufs"] == pytest.approx(-23.0, abs=0.1)


def test_3341_case_5_the_relative_gate_reads_minus_23_lufs(tmp_path):
    audio = stereo(sine(-26, 20.1), sine(-20, 20.1), sine(-26, 20.1))
    assert measured(tmp_path, audio)["integratedLufs"] == pytest.approx(-23.0, abs=0.1)


# --- EBU Tech 3342: loudness range -----------------------------------------------------------------


@pytest.mark.parametrize(("first", "second", "lra"), [(-20, -30, 10), (-20, -15, 5), (-40, -20, 20)])
def test_3342_two_levels_give_their_difference_as_loudness_range(tmp_path, first, second, lra):
    m = measured(tmp_path, stereo(sine(first, 20), sine(second, 20)))
    assert m["loudnessRangeLu"] == pytest.approx(lra, abs=0.1)


# --- EBU Tech 3341: true peak (cases 15 to 17) --------------------------------------------------------


def faded(audio: np.ndarray, seconds: float = 0.01) -> np.ndarray:
    """A short fade at each end, so the tone's start and stop don't add an overshoot of their own."""
    n = int(seconds * RATE)
    ramp = np.linspace(0, 1, n)
    audio = audio.copy()
    audio[:n] *= ramp
    audio[-n:] *= ramp[::-1]
    return audio


@pytest.mark.parametrize(
    ("dbfs", "freq", "phase", "true_peak"),
    [
        (-6, RATE / 4, 0, -6.0),  # case 15: samples land on the peaks
        (-6, RATE / 4, 45, -6.0),  # case 16: samples land between the peaks, 3 dB under them
        (-6, RATE / 3, 60, -6.0),  # case 17
    ],
)
def test_3341_true_peak_finds_the_peak_between_samples(tmp_path, dbfs, freq, phase, true_peak):
    m = measured(tmp_path, stereo(faded(sine(dbfs, 5, freq, phase))))
    assert true_peak - 0.4 <= m["truePeakDbtp"] <= true_peak + 0.2


def test_true_peak_reads_above_the_sample_peak_when_the_peak_falls_between_samples(tmp_path):
    m = measured(tmp_path, stereo(sine(-6, 5, RATE / 4, 45)))
    assert m["samplePeakDbfs"] == pytest.approx(-9.0, abs=0.1)
    assert m["truePeakDbtp"] > m["samplePeakDbfs"] + 2.5


# --- the rest of the measurements ----------------------------------------------------------------


def test_peak_to_loudness_and_crest_factor_of_a_sine(tmp_path):
    # A sine's peak sits 3 dB over its RMS; a 1 kHz stereo sine at −23 dBFS reads −23 LUFS.
    m = measured(tmp_path, stereo(sine(-23, 20)))
    assert m["crestFactorDb"] == pytest.approx(3.0, abs=0.1)
    assert m["plrDb"] == pytest.approx(m["truePeakDbtp"] - m["integratedLufs"], abs=0.05)
    assert m["plrDb"] == pytest.approx(0.0, abs=0.3)


def test_clipping_runs_count_three_or_more_samples_in_a_row_at_full_scale(tmp_path):
    audio = stereo(sine(-12, 2))
    audio[1000:1010] = 1.0  # one run of 10
    audio[5000:5004] = -1.0  # one run of 4
    audio[9000:9002] = 1.0  # two in a row: not a clip
    clipping = measured(tmp_path, audio)["clipping"]
    assert clipping == {"runs": 2, "longestRun": 10, "clippedSamples": 14}


def test_a_clean_mix_has_no_clipping(tmp_path):
    assert measured(tmp_path, stereo(sine(-12, 2)))["clipping"] == {"runs": 0, "longestRun": 0, "clippedSamples": 0}


def test_band_spectrum_puts_a_sine_in_its_band(tmp_path):
    bands = measured(tmp_path, stereo(sine(-20, 5, 40)))["bandsDb"]
    assert set(bands) == {"sub", "low", "low-mid", "presence", "air"}
    assert bands["sub"] == pytest.approx(0.0, abs=0.1)  # all the energy, relative to the whole
    assert max(bands["low-mid"], bands["presence"], bands["air"]) < -40


def test_each_section_gets_its_own_loudness(tmp_path):
    sections = [{"label": "breakdown", "start": 0, "end": 10}, {"label": "drop", "start": 10, "end": 20}]
    result = analyze_mix(tmp_path, stereo(sine(-30, 10), sine(-20, 10)), sections=sections)
    got = result["mixdown"]["sections"]
    assert [s["label"] for s in got] == ["breakdown", "drop"]
    assert got[0]["integratedLufs"] == pytest.approx(-30.0, abs=0.1)
    assert got[1]["integratedLufs"] == pytest.approx(-20.0, abs=0.1)


def test_other_sample_rates_measure_the_same(tmp_path):
    m = measured(tmp_path, stereo(sine(-23, 20, rate=44100)), rate=44100)
    assert m["integratedLufs"] == pytest.approx(-23.0, abs=0.1)
    assert m["sampleRate"] == 44100
    assert m["durationSeconds"] == pytest.approx(20.0, abs=0.01)


def test_a_mono_bounce_is_measured_as_if_played_on_both_speakers(tmp_path):
    m = measured(tmp_path, sine(-23, 20)[:, None])
    assert m["integratedLufs"] == pytest.approx(-23.0, abs=0.1)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg is not installed")
def test_ffmpeg_cross_check_agrees_with_pyebur128(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-26, 20.1), sine(-20, 20.1), sine(-26, 20.1)), crossCheck=True)
    check = result["mixdown"]["crossCheck"]
    assert check["tool"] == "ffmpeg ebur128"
    assert check["integratedLufs"] == pytest.approx(result["mixdown"]["integratedLufs"], abs=0.1)
    assert check["truePeakDbtp"] == pytest.approx(result["mixdown"]["truePeakDbtp"], abs=0.2)


def test_references_are_measured_too(tmp_path):
    ref = tmp_path / "Someone Else - Big Tune.wav"
    soundfile.write(ref, stereo(sine(-9, 10, 100)).astype(np.float32), RATE, subtype="FLOAT")
    result = analyze_mix(tmp_path, stereo(sine(-20, 10)), references=[str(ref)])
    [measured_ref] = result["references"]
    assert measured_ref["path"] == str(ref)
    assert measured_ref["integratedLufs"] > -15  # a −9 dBFS tone at 100 Hz, lightly weighted down
    assert measured_ref["bandsDb"]["low"] == pytest.approx(0.0, abs=0.1)


def test_the_answer_says_which_live_set_it_read_and_how_long_measuring_took(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-20, 2)))
    assert result["liveSet"] == {"creator": "Ableton Live 12.1.5", "minorVersion": "12.0_12117"}
    assert result["mixdown"]["file"] == "Superfly Main.wav"
    assert 0 < result["seconds"] < 30


# --- the headroom check: planted problems -----------------------------------------------------------


def headroom_findings(result: dict) -> list[dict]:
    """The fixture Set has settings findings of its own (M7: Bass sends to a reverb); these tests are about headroom."""
    return [f for f in result["findings"] if f["check"] == "headroom"]


def finding(result: dict, finding_id: str) -> dict | None:
    return next((f for f in result["findings"] if f["id"] == finding_id), None)


def test_a_mix_with_no_headroom_gets_the_headroom_finding(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-0.5, 10, 997)))
    hot = finding(result, "headroom.peaks-too-hot")
    assert hot is not None
    assert hot["step"] == "Headroom"
    assert hot["liveTrack"] == "Main"
    assert hot["confidence"] == "measured"
    assert hot["measured"]["unit"] == "dBTP"
    assert hot["measured"]["value"] == pytest.approx(-0.5, abs=0.3)
    assert hot["target"] == {"min": -6, "max": -3}
    assert result["fine"] == [] or all(f["id"] != "headroom.peaks" for f in result["fine"])


def test_a_clean_mix_gets_no_finding_and_is_listed_as_checked_and_fine(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-4.5, 10, 997)))
    assert headroom_findings(result) == []
    fine = next(f for f in result["fine"] if f["id"] == "headroom.peaks")
    assert fine["measured"]["value"] == pytest.approx(-4.5, abs=0.3)
    assert fine["target"] == {"min": -6, "max": -3}


def test_a_mix_that_is_too_quiet_is_told_to_come_up(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-12, 10, 997)))
    low = finding(result, "headroom.peaks-too-low")
    assert low is not None and low["confidence"] == "measured"


def test_clipping_in_the_mixdown_is_part_of_the_headroom_finding(tmp_path):
    audio = stereo(sine(-4.5, 4, 997))
    audio[1000:1010] = 1.0
    hot = finding(analyze_mix(tmp_path, audio), "headroom.peaks-too-hot")
    assert hot is not None
    assert "clip" in hot["detail"].lower()


def test_the_targets_come_from_the_track_settings(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-4.5, 4, 997)), targets={"mixPeakDbtp": {"min": -8, "max": -5}})
    assert finding(result, "headroom.peaks-too-hot")["target"] == {"min": -8, "max": -5}


def test_a_limiter_on_the_main_track_that_reaches_its_ceiling_is_a_finding(tmp_path):
    # The fixture's Main Limiter has its ceiling at −0.3 dB; a mix peaking there is being limited.
    result = analyze_mix(tmp_path, stereo(np.clip(sine(0, 10, 997), -0.966, 0.966)), limiter_on_main=True)
    limiter = finding(result, "headroom.main-limiter")
    assert limiter is not None
    assert limiter["liveTrack"] == "Main"
    assert limiter["where"] == "Main › Limiter"
    assert limiter["confidence"] == "measured"


def test_a_limiter_on_the_main_track_that_never_reaches_its_ceiling_is_checked_and_fine(tmp_path):
    result = analyze_mix(tmp_path, stereo(sine(-4.5, 10, 997)), limiter_on_main=True)
    assert headroom_findings(result) == []
    assert any(f["id"] == "headroom.main-limiter" for f in result["fine"])


def test_a_third_party_limiter_on_main_is_a_finding_from_settings(tmp_path):
    xml = (FIXTURES / "live-12.als.xml").read_text()
    start, end = xml.index("<Limiter "), xml.index("</Limiter>") + len("</Limiter>")
    plugin = """<PluginDevice Id="9"><On><Manual Value="true" /></On><UserName Value="" />
        <PluginDesc><Vst3PluginInfo Id="0"><Name Value="FabFilter Pro-L 2" /><Uid><Fields.0 Value="1" /></Uid></Vst3PluginInfo></PluginDesc>
        </PluginDevice>"""
    als = tmp_path / "Superfly.als"
    als.write_bytes(gzip.compress((xml[:start] + plugin + xml[end:]).encode()))
    folder = bounce(tmp_path, "Superfly Main.wav", stereo(sine(-4.5, 4, 997)))
    result = analyze(
        {"liveSetPath": str(als), "bouncesFolder": str(folder), "mixdown": "Superfly Main.wav", "targets": {"mixPeakDbtp": MIX_PEAKS}}
    )
    limiter = finding(result, "headroom.main-limiter")
    assert limiter is not None
    assert limiter["confidence"] == "setting"
    assert "Pro-L" in limiter["where"]


def test_a_limiter_switched_off_on_main_is_checked_and_fine(tmp_path):
    xml = (FIXTURES / "live-12.als.xml").read_text()
    start = xml.index("<Limiter ")
    xml = xml[:start] + xml[start:].replace('<On><Manual Value="true" />', '<On><Manual Value="false" />', 1)
    als = tmp_path / "Superfly.als"
    als.write_bytes(gzip.compress(xml.encode()))
    folder = bounce(tmp_path, "Superfly Main.wav", stereo(sine(-4.5, 4, 997)))
    result = analyze({"liveSetPath": str(als), "bouncesFolder": str(folder), "mixdown": "Superfly Main.wav"})
    assert headroom_findings(result) == []
    assert any(f["id"] == "headroom.main-limiter" for f in result["fine"])


# --- errors ---------------------------------------------------------------------------------------


def call_error(params: dict) -> dict:
    response = handle_line(json.dumps({"id": 1, "method": "mix.analyze", "params": params}))
    assert "error" in response, response
    return response["error"]


def test_a_missing_mixdown_is_an_error_the_app_can_name(tmp_path):
    folder = tmp_path / "Elynt Bounces"
    folder.mkdir()
    error = call_error({"liveSetPath": str(live_set(tmp_path)), "bouncesFolder": str(folder), "mixdown": "Nope.wav"})
    assert error["code"] == "file_not_found"


def test_a_silent_mixdown_is_an_error(tmp_path):
    folder = bounce(tmp_path, "Superfly Main.wav", np.zeros((RATE * 2, 2)))
    error = call_error({"liveSetPath": str(live_set(tmp_path)), "bouncesFolder": str(folder), "mixdown": "Superfly Main.wav"})
    assert error["code"] == "silent_audio"


def test_bad_params_are_a_bad_request(tmp_path):
    assert call_error({})["code"] == "bad_request"
