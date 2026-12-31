"""Tests for downloading and naming cached audio files."""

import os

import pytest
import yt_dlp
from django.contrib.auth.models import User

from api import sync_views
from api.library_views import _run_library_sync
from api.models import AudioFingerprint, LibraryPlaylist, SourceConnection, TrackSource
from api.sync_views import _rename_audio


def _file(folder, name, content):
    path = folder / name
    path.write_text(content)
    return str(path)


def test_renames_to_artist_and_title(tmp_path):
    new = _rename_audio(_file(tmp_path, "soundcloud_1.mp3", "a"), "Kendal", "Street View")
    assert os.listdir(tmp_path) == ["Kendal - Street View.mp3"]
    assert new == str(tmp_path / "Kendal - Street View.mp3")


def test_same_name_never_overwrites_the_other_track(tmp_path):
    first = _rename_audio(_file(tmp_path, "soundcloud_1.mp3", "a"), "A", "T")
    second = _rename_audio(_file(tmp_path, "youtube_2.mp3", "b"), "A", "T")
    assert second == str(tmp_path / "A - T [youtube_2].mp3")
    assert (open(first).read(), open(second).read()) == ("a", "b")


def test_unsafe_and_very_long_titles_stay_in_the_folder(tmp_path):
    for i, title in enumerate(["AC/DC: ../live?", "é" * 400]):
        new = _rename_audio(_file(tmp_path, f"soundcloud_{i}.mp3", "a"), "X", title)
        assert os.path.dirname(new) == str(tmp_path) and os.path.exists(new)
        assert f"soundcloud_{i}" not in new


def test_without_title_keeps_the_id_name(tmp_path):
    path = _file(tmp_path, "soundcloud_1.mp3", "a")
    assert _rename_audio(path, "Kendal", "") == path and os.path.exists(path)


# ── Downloads ────────────────────────────────────────────────────────────────

@pytest.fixture
def track(settings, tmp_path, monkeypatch):
    settings.AUDIO_CACHE_DIR = tmp_path
    monkeypatch.setattr(sync_views.time, "sleep", lambda _seconds: None)
    return TrackSource.objects.create(platform="youtube_publish", track_id="abc", url="http://x", title="T")


def _fake_ytdl(monkeypatch, folder, errors):
    """Replace yt-dlp: each attempt raises the next error, then the file is written."""
    calls = []

    class FakeYDL:
        def __init__(self, opts): pass
        def __enter__(self): return self
        def __exit__(self, *exc): return False

        def download(self, urls):
            calls.append(urls)
            if len(calls) <= len(errors):
                raise yt_dlp.utils.DownloadError(errors[len(calls) - 1])
            (folder / "youtube_publish_abc.mp3").write_bytes(b"audio")

    monkeypatch.setattr(sync_views.yt_dlp, "YoutubeDL", FakeYDL)
    return calls


@pytest.mark.django_db
def test_403_is_retried(track, tmp_path, monkeypatch):
    calls = _fake_ytdl(monkeypatch, tmp_path, ["HTTP Error 403: Forbidden"] * 2)
    path = sync_views._get_or_download_audio(track.platform, track.track_id, track.url)
    assert path == str(tmp_path / "T.mp3") and len(calls) == 3


@pytest.mark.django_db
@pytest.mark.parametrize("error, tries", [("HTTP Error 403: Forbidden", 3), ("This video is DRM protected", 1)])
def test_gives_up(track, tmp_path, monkeypatch, error, tries):
    calls = _fake_ytdl(monkeypatch, tmp_path, [error] * 9)
    assert sync_views._get_or_download_audio(track.platform, track.track_id, track.url) is None
    assert len(calls) == tries


@pytest.mark.django_db
def test_resync_downloads_analysed_tracks_without_a_file(track, settings, monkeypatch):
    settings.SHAZAM_ENABLED = settings.LOCAL_FINGERPRINT_ENABLED = False
    TrackSource.objects.filter(id=track.id).update(fingerprint=AudioFingerprint.objects.create())
    user = User.objects.create_user("u", password="secret")
    source = SourceConnection.objects.create(user=user, source_type="youtube_publish", name="yt")
    lp = LibraryPlaylist.objects.create(user=user, source=source, playlist_id="1", playlist_name="p")
    monkeypatch.setattr(sync_views, "_get_tracks_for_source",
                        lambda *a: [{"id": "abc", "url": "http://x", "title": "T"}])
    monkeypatch.setattr("django.db.connection.close", lambda: None)  # the sync thread closes its own
    asked = []
    monkeypatch.setattr(sync_views, "_get_or_download_audio", lambda *a: asked.append(a))
    _run_library_sync(lp.id)
    assert asked == [("youtube_publish", "abc", "http://x")]
