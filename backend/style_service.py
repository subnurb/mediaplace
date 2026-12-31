"""Music style detection: listens to the audio with the Discogs-EffNet model (400 Discogs styles).

Model: https://essentia.upf.edu/models.html, licensed CC BY-NC-SA 4.0 (non-commercial use only).
It is downloaded to style_model/ on first use.

Returns an empty list on any failure (model unavailable, unreadable audio, unclear style).
"""

import hashlib
import json
import logging
import os
import tempfile
from functools import lru_cache
from math import gcd
from pathlib import Path

import requests

logger = logging.getLogger(__name__)

_MODEL_DIR = Path(__file__).parent / "style_model"
_MODEL_URL = "https://essentia.upf.edu/models/music-style-classification/discogs-effnet/"
_MODEL_SHA256 = {
    "discogs-effnet-bsdynamic-1.onnx": "a280825b334797cf677939db8cd5762c0392aedd0ca6415dbc1cd083f045e43c",
    "discogs-effnet-bsdynamic-1.json": "1e140159496f7f932e4267b478e246bd60fbd526a7a67d3e12684a2978916420",
}

# Discogs files all club music under "Electronic", so its styles get a DJ genre here.
# Styles of the other Discogs genres (Reggae, Jazz, Rock…) keep their Discogs genre.
_GENRES = {
    "House": ["House", "Acid House", "Beatdown", "Deep House", "Electro House", "Euro House", "Garage House",
              "Ghetto House", "Hip-House", "Italo House", "Progressive House", "Tech House", "Tribal",
              "Tribal House", "Tropical House"],
    "Techno": ["Techno", "Acid", "Bleep", "Deep Techno", "Dub Techno", "Hard Techno", "Minimal",
               "Minimal Techno", "Schranz"],
    "Trance": ["Trance", "Goa Trance", "Hard Trance", "Progressive Trance", "Psy-Trance", "Tech Trance"],
    "Hard Dance": ["Breakcore", "Donk", "Gabber", "Hands Up", "Happy Hardcore", "Hard House", "Hardcore",
                   "Hardstyle", "Jumpstyle", "Makina", "Speedcore"],
    "Drum n Bass": ["Drum n Bass", "Halftime", "Jungle"],
    "Bass Music": ["Bassline", "Dubstep", "Ghetto", "Grime", "Juke", "Speed Garage", "UK Garage"],
    "Breaks": ["Breaks", "Big Beat", "Breakbeat", "Broken Beat", "Progressive Breaks"],
    "Electro": ["Electro", "EBM", "Electroclash", "Freestyle", "Industrial", "New Beat"],
    "Disco": ["Disco", "Disco Polo", "Euro-Disco", "Hi NRG", "Italo-Disco", "Nu-Disco"],
    "Dance": ["Dance-pop", "Eurobeat", "Eurodance", "Italodance"],
    "Downtempo": ["Downtempo", "Acid Jazz", "Chillwave", "Future Jazz", "Illbient", "Jazzdance", "Trip Hop"],
    "Ambient": ["Ambient", "Berlin-School", "Dark Ambient", "Drone", "Dungeon Synth", "Modern Classical", "New Age"],
    "Synth": ["Chiptune", "Darkwave", "New Wave", "Synth-pop", "Synthwave", "Vaporwave"],
    "Experimental": ["Experimental", "Abstract", "Glitch", "IDM", "Leftfield", "Musique Concrète", "Neofolk",
                     "Noise", "Power Electronics", "Rhythmic Noise", "Sound Collage"],
    "Hip Hop": ["Hip Hop"],
    "Latin": ["Latin"],
    "Reggae": ["Dub"],
}
_GENRE_OF = {style: genre for genre, styles in _GENRES.items() for style in styles}

# Below this score the model has no clear answer: no style beats a wrong one
_MIN_SCORE = 0.15


def _model_file(name: str) -> Path:
    path = _MODEL_DIR / name
    if not path.exists():
        res = requests.get(_MODEL_URL + name, timeout=60)
        res.raise_for_status()
        if hashlib.sha256(res.content).hexdigest() != _MODEL_SHA256[name]:
            raise ValueError(f"unexpected content for {name}")
        _MODEL_DIR.mkdir(exist_ok=True)
        # Written aside then renamed, so that a parallel analysis never reads half a file
        with tempfile.NamedTemporaryFile(dir=_MODEL_DIR, delete=False) as f:
            f.write(res.content)
        os.replace(f.name, path)
    return path


def _genre_pair(label: str) -> tuple[str, str]:
    """"Electronic---Tech House" → ("House", "Tech House"). No sub-genre when it is the genre itself."""
    genre, style = label.split("---")
    if genre != "Rock":  # Hardcore, Industrial or Noise are different music in Rock
        genre = _GENRE_OF.get(style, genre)
    return genre, "" if style == genre else style


@lru_cache(maxsize=1)
def _load_model():
    """Return (session, [genre, sub-genre] pairs in the order of the model's scores)."""
    import onnxruntime

    model, meta = (_model_file(name) for name in _MODEL_SHA256)
    session = onnxruntime.InferenceSession(str(model), providers=["CPUExecutionProvider"])
    return session, [_genre_pair(c) for c in json.loads(meta.read_text())["classes"]]


def detect_styles(audio_path: str) -> list[list[str]]:
    """Return up to three [genre, sub-genre] pairs, best first, from the middle two minutes of the track."""
    try:
        import librosa
        import numpy as np
        from scipy.signal import resample_poly

        from music_matcher import _load_audio_samples

        session, pairs = _load_model()
        y, sr = _load_audio_samples(audio_path, duration=120)
        divisor = gcd(sr, 16000)
        y = resample_poly(y, 16000 // divisor, sr // divisor)

        # Input the model was trained on: patches of 128 frames × 96 log mel bands
        mel = librosa.feature.melspectrogram(y=y, sr=16000, n_fft=512, hop_length=256, n_mels=96)
        bands = np.log10(1 + 10000 * mel).T.astype("float32")
        patches = bands[:len(bands) // 128 * 128].reshape(-1, 128, 96)
        if not len(patches):
            return []
        scores = session.run(None, {session.get_inputs()[0].name: patches})[0].mean(axis=0)

        best = scores.max()
        if best < _MIN_SCORE:
            return []
        # Styles overlap (House / Deep House): keep the runners-up that score close to the best
        close = [pairs[i] for i in scores.argsort()[::-1][:3] if scores[i] >= 0.6 * best]
        return [list(pair) for pair in dict.fromkeys(close)]
    except Exception as exc:
        logger.warning("[style] detection failed: %s", exc)
        return []
