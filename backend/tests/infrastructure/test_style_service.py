"""Tests for style detection, with a fake model whose scores are known."""

from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

import style_service

LABELS = ["Electronic---House", "Electronic---Deep House", "Electronic---Tech House", "Electronic---Techno",
          "Electronic---Dub", "Reggae---Dub"]
PAIRS = [style_service._genre_pair(label) for label in LABELS]


@pytest.fixture
def detect(tmp_path, monkeypatch):
    def run(scores, seconds=10):
        def model(_, inputs):
            assert inputs["mel"].shape[1:] == (128, 96) and inputs["mel"].dtype == np.float32
            return [np.tile(np.array(scores, dtype="float32"), (len(inputs["mel"]), 1))]

        session = SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name="mel")], run=model)
        monkeypatch.setattr(style_service, "_load_model", lambda: (session, PAIRS))
        path = tmp_path / "t.wav"
        sf.write(path, np.random.default_rng(0).normal(0, 0.1, int(44100 * seconds)), 44100)
        return style_service.detect_styles(str(path))
    return run


@pytest.mark.parametrize("scores, styles", [
    ([.5, .6, .2, .1, 0, 0], [["House", "Deep House"], ["House", ""]]),    # best first, distant scores dropped
    ([.5, .5, .5, .49, 0, 0], [["House", "Tech House"], ["House", "Deep House"], ["House", ""]]),  # three at most
    ([0, 0, 0, 0, .5, .4], [["Reggae", "Dub"]]),         # same style under two Discogs genres
    ([.14, .1, 0, 0, 0, 0], []),                          # no clear answer
])
def test_keeps_the_best_styles(detect, scores, styles):
    assert detect(scores) == styles


@pytest.mark.parametrize("label, pair", [
    ("Electronic---Techno", ("Techno", "")),
    ("Electronic---Hardcore", ("Hard Dance", "Hardcore")),
    ("Rock---Hardcore", ("Rock", "Hardcore")),
    ("Funk / Soul---Disco", ("Disco", "")),
    ("Jazz---Bop", ("Jazz", "Bop")),
])
def test_discogs_styles_are_filed_under_dj_genres(label, pair):
    assert style_service._genre_pair(label) == pair


def test_too_short_or_unreadable_audio_has_no_style(detect, tmp_path):
    assert detect([.9] * 6, seconds=0.5) == []
    assert style_service.detect_styles(str(tmp_path / "missing.mp3")) == []


def test_corrupt_model_download_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(style_service, "_MODEL_DIR", tmp_path)
    monkeypatch.setattr(style_service.requests, "get",
                        lambda *a, **k: SimpleNamespace(content=b"error page", raise_for_status=lambda: None))
    with pytest.raises(ValueError):
        style_service._model_file("discogs-effnet-bsdynamic-1.json")
    assert list(tmp_path.iterdir()) == []
