"""The space map (M5), tested at the helper's `mix.analyze` call: stems go in with their Live tracks,
and the answer carries the 5 bands x mid/side grid, each stem's share of each cell, and the problem cells.

Bounces are synthetic, with planted problems as in the prototype's generator (branch prototype/stepping-stones).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import soundfile

from test_mix_analyze import RATE, analyze, bounce, live_set, sine

SECONDS = 4


def mono(signal: np.ndarray) -> np.ndarray:
    return np.stack([signal, signal], axis=1)


def wide(dbfs: float, freq: float, phase_deg: float = 90) -> np.ndarray:
    """The same tone on both sides, the right one shifted: the further from 0°, the more of it is side."""
    return np.stack([sine(dbfs, SECONDS, freq), sine(dbfs, SECONDS, freq, phase_deg)], axis=1)


def tone(dbfs: float, freq: float) -> np.ndarray:
    return mono(sine(dbfs, SECONDS, freq))


def analyze_stems(tmp_path: Path, stems: dict[str, np.ndarray], references: list[np.ndarray] = (), **extra) -> dict:
    """Bounces each stem as "Superfly <Live track>.wav" and their sum as the mixdown, then runs Analyze."""
    mix = sum(stems.values())
    folder = bounce(tmp_path, "Superfly Main.wav", mix)
    for name, audio in stems.items():
        bounce(tmp_path, f"Superfly {name}.wav", audio)
    ref_paths = []
    for i, audio in enumerate(references):
        path = tmp_path / f"Reference {i}.wav"
        soundfile.write(path, audio.astype(np.float32), RATE, subtype="FLOAT")
        ref_paths.append(str(path))
    params = {
        "liveSetPath": str(live_set(tmp_path)),
        "bouncesFolder": str(folder),
        "mixdown": "Superfly Main.wav",
        "references": ref_paths,
        "targets": {"mixPeakDbtp": {"min": -6, "max": -3}},
        "stems": [{"file": f"Superfly {name}.wav", "liveTrack": name} for name in stems],
        **extra,
    }
    return analyze(params)


def cell(result: dict, cell_id: str) -> dict:
    return next(c for c in result["spaceMap"]["cells"] if c["id"] == cell_id)


def problem_kinds(c: dict) -> list[str]:
    return [p["kind"] for p in c["problems"]]


def test_the_map_is_five_bands_by_mid_and_side(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-12, 45)})
    space = result["spaceMap"]
    assert space["bands"] == ["sub", "low", "low-mid", "presence", "air"]
    assert [c["id"] for c in space["cells"]] == [
        "sub-mid", "low-mid", "low-mid-mid", "presence-mid", "air-mid",
        "sub-side", "low-side", "low-mid-side", "presence-side", "air-side",
    ]


def test_each_cell_names_the_live_track_that_fills_it_most(tmp_path):
    result = analyze_stems(
        tmp_path,
        {
            "Kick": tone(-12, 45),
            "Bass": tone(-12, 110) + tone(-40, 45),
            "A-Reverb": wide(-18, 3000, 180),  # all side
        },
    )
    assert cell(result, "sub-mid")["leader"] == "Kick"
    assert cell(result, "low-mid")["leader"] == "Bass"
    assert cell(result, "presence-side")["leader"] == "A-Reverb"
    shares = {s["liveTrack"]: s["share"] for s in cell(result, "sub-mid")["shares"]}
    assert shares["Kick"] == pytest.approx(0.9995, abs=0.002)  # Bass's tone there is 28 dB down
    assert shares["Bass"] == pytest.approx(0.0005, abs=0.002)
    assert sum(shares.values()) == pytest.approx(1.0, abs=0.01)
    # A mono stem puts nothing in the side cells.
    assert all(s["liveTrack"] != "Kick" for s in cell(result, "sub-side")["shares"])


def test_shares_are_listed_biggest_first_with_the_file_they_came_from(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-20, 110), "Bass": tone(-12, 110)})
    [first, second] = cell(result, "low-mid")["shares"]
    assert (first["liveTrack"], first["file"]) == ("Bass", "Superfly Bass.wav")
    assert second["liveTrack"] == "Kick"
    assert first["share"] > second["share"]


def test_a_wide_sub_stem_flags_the_sub_side_cell(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-14, 50), "Bass": wide(-12, 40, 120)})
    sub_side = cell(result, "sub-side")
    assert "too-wide" in problem_kinds(sub_side)
    assert sub_side["leader"] == "Bass"
    assert sub_side["sideMinusMidDb"] > -10
    problem = next(p for p in sub_side["problems"] if p["kind"] == "too-wide")
    assert problem["liveTracks"] == ["Bass"]
    assert result["spaceMap"]["flagged"] == [c["id"] for c in result["spaceMap"]["cells"] if c["problems"]]
    assert "sub-side" in result["spaceMap"]["flagged"]


def test_a_mono_sub_does_not_flag_the_sub_side_cell(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-14, 50), "Bass": tone(-12, 40)})
    assert cell(result, "sub-side")["problems"] == []
    assert cell(result, "sub-side")["sideMinusMidDb"] < -60


def test_two_live_tracks_filling_the_same_space_equally_collide(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-12, 90), "Bass": tone(-12, 140)})
    low = cell(result, "low-mid")
    [collision] = [p for p in low["problems"] if p["kind"] == "collision"]
    assert sorted(collision["liveTracks"]) == ["Bass", "Kick"]


def test_one_live_track_well_on_top_is_not_a_collision(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-12, 90), "Bass": tone(-30, 140)})
    assert "collision" not in problem_kinds(cell(result, "low-mid"))


def test_a_near_silent_space_is_never_a_collision(tmp_path):
    result = analyze_stems(tmp_path, {"Kick": tone(-12, 90) + tone(-70, 8000), "Bass": tone(-12, 140) + tone(-70, 9000)})
    assert "collision" not in problem_kinds(cell(result, "air-mid"))


def test_side_cells_compare_side_against_mid_with_the_reference(tmp_path):
    # The mix's presence is as much side as mid; the reference's is mostly mid.
    stems = {"Lead": tone(-12, 3000), "Pad": wide(-12, 3500, 180)}
    reference = tone(-12, 3000) + wide(-30, 3500, 180)
    result = analyze_stems(tmp_path, stems, references=[reference])
    presence = cell(result, "presence-side")
    assert presence["sideMinusMidDb"] == pytest.approx(0, abs=1)
    assert presence["referenceSideMinusMidDb"] == pytest.approx(-18, abs=1)
    assert presence["rough"] is False
    assert "too-wide" in problem_kinds(presence)
    problem = next(p for p in presence["problems"] if p["kind"] == "too-wide")
    assert problem["liveTracks"] == ["Pad"]


def test_a_mix_as_wide_as_its_reference_is_fine(tmp_path):
    stems = {"Lead": tone(-12, 3000), "Pad": wide(-24, 3500, 180)}
    reference = tone(-12, 3000) + wide(-24, 3500, 180)
    result = analyze_stems(tmp_path, stems, references=[reference])
    assert cell(result, "presence-side")["problems"] == []


def test_a_mix_much_narrower_than_its_reference_is_flagged_too_narrow(tmp_path):
    stems = {"Lead": tone(-12, 3000)}
    reference = tone(-12, 3000) + wide(-15, 3500, 180)
    result = analyze_stems(tmp_path, stems, references=[reference])
    assert "too-narrow" in problem_kinds(cell(result, "presence-side"))


def test_without_references_side_cells_use_the_rough_targets(tmp_path):
    result = analyze_stems(tmp_path, {"Lead": tone(-12, 3000)})
    presence = cell(result, "presence-side")
    assert presence["rough"] is True
    assert presence["referenceSideMinusMidDb"] is None
    assert presence["target"]["max"] > presence["target"]["min"]
    assert cell(result, "presence-mid")["target"] is None


def test_the_side_targets_can_come_from_the_track_settings(tmp_path):
    targets = {"mixPeakDbtp": {"min": -6, "max": -3}, "sideMinusMidDb": {"presence": {"min": -40, "max": -30}}}
    result = analyze_stems(tmp_path, {"Lead": tone(-12, 3000), "Pad": wide(-24, 3500, 180)}, targets=targets)
    presence = cell(result, "presence-side")
    assert presence["target"] == {"min": -40, "max": -30}
    assert "too-wide" in problem_kinds(presence)


def test_a_stem_with_no_live_track_is_named_by_its_file(tmp_path):
    folder = bounce(tmp_path, "Superfly Main.wav", tone(-12, 110))
    bounce(tmp_path, "Mystery.wav", tone(-12, 110))
    result = analyze(
        {
            "liveSetPath": str(live_set(tmp_path)),
            "bouncesFolder": str(folder),
            "mixdown": "Superfly Main.wav",
            "references": [],
            "targets": {},
            "stems": [{"file": "Mystery.wav", "liveTrack": None}],
        }
    )
    low = cell(result, "low-mid")
    assert low["leader"] == "Mystery"
    assert low["shares"][0]["liveTrack"] is None


def test_without_stems_the_map_still_has_side_against_mid_but_no_leaders(tmp_path):
    folder = bounce(tmp_path, "Superfly Main.wav", wide(-12, 40, 120))
    result = analyze(
        {
            "liveSetPath": str(live_set(tmp_path)),
            "bouncesFolder": str(folder),
            "mixdown": "Superfly Main.wav",
            "references": [],
            "targets": {},
        }
    )
    sub_side = cell(result, "sub-side")
    assert sub_side["leader"] is None and sub_side["shares"] == []
    assert "too-wide" in problem_kinds(sub_side)


def test_stems_must_be_a_list_of_files(tmp_path):
    from test_mix_analyze import call_error

    folder = bounce(tmp_path, "Superfly Main.wav", tone(-12, 110))
    base = {"liveSetPath": str(live_set(tmp_path)), "bouncesFolder": str(folder), "mixdown": "Superfly Main.wav"}
    assert call_error({**base, "stems": "Kick.wav"})["code"] == "bad_request"
    assert call_error({**base, "stems": [{"file": "Gone.wav", "liveTrack": "Kick"}]})["code"] == "file_not_found"
