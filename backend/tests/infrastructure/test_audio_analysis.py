"""Tests for BPM and key detection, on synthetic audio whose answer is known."""

import numpy as np
import pytest
import soundfile as sf

from music_matcher import analyze_audio_features


def _track(path, sr, bpm, chord, seconds=40):
    """A held chord over a loud kick drum on every beat."""
    t = np.arange(sr * seconds) / sr
    music = sum(np.sin(2 * np.pi * 440 * 2 ** ((note - 9) / 12) * h * t) / h for note in chord for h in (1, 2))
    since_kick = t % (60 / bpm)
    kick = np.sin(2 * np.pi * 50 * since_kick) * np.exp(-since_kick * 25)
    y = 0.1 * music + 3 * kick
    sf.write(path, y / np.abs(y).max(), sr)
    return str(path)


@pytest.mark.parametrize("sr", [44100, 48000])
@pytest.mark.parametrize("bpm, chord, key, mode", [
    (128, (9, 12, 16), "A", "minor"),
    (124, (2, 5, 9), "D", "minor"),
    (174, (7, 11, 14), "G", "major"),
])
def test_key_and_bpm_do_not_depend_on_the_sample_rate(tmp_path, sr, bpm, chord, key, mode):
    res = analyze_audio_features(_track(tmp_path / "t.wav", sr, bpm, chord))
    assert (res["key"], res["mode"]) == (key, mode)
    assert res["tempo"] == pytest.approx(bpm, abs=0.2)


def test_very_short_audio_does_not_fail(tmp_path):
    assert analyze_audio_features(_track(tmp_path / "t.wav", 44100, 120, (0, 4, 7), seconds=0.2))["key"]
