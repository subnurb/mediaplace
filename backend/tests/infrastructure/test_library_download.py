"""Tests for the ZIP downloads: one playlist, or a filtered library selection."""

import io
import zipfile

import pytest
from django.contrib.auth.models import User

from api.models import AudioFingerprint, CachedAudio, DjTrack, LibraryEntry, LibraryPlaylist, SourceConnection, TrackSource

pytestmark = pytest.mark.django_db


@pytest.fixture
def playlist(tmp_path):
    user = User.objects.create_user("owner", password="secret")
    source = SourceConnection.objects.create(user=user, source_type="soundcloud", name="sc")
    lp = LibraryPlaylist.objects.create(
        user=user, source=source, playlist_id="1", playlist_name="Upper/groove", track_count=3,
    )
    # "a" is on disk, "b" has a record but its file is gone, "c" was never downloaded
    for i, name in enumerate("abc"):
        ts = TrackSource.objects.create(platform="soundcloud", track_id=name, title=name)
        LibraryEntry.objects.create(library_playlist=lp, track_source=ts, position=i)
        if name != "c":
            CachedAudio.objects.create(track_source=ts, file_path=str(tmp_path / f"{name}.mp3"))
    (tmp_path / "a.mp3").write_bytes(b"audio")
    return lp


def test_zip_contains_only_the_files_on_disk(client, playlist):
    client.force_login(playlist.user)
    res = client.get(f"/api/library/settings/{playlist.id}/download/")
    assert res.status_code == 200
    assert 'filename="Upper_groove.zip"' in res["Content-Disposition"]
    with zipfile.ZipFile(io.BytesIO(b"".join(res.streaming_content))) as zf:
        assert zf.namelist() == ["a.mp3"] and zf.read("a.mp3") == b"audio"


def test_no_file_on_disk_is_404(client, playlist, tmp_path):
    (tmp_path / "a.mp3").unlink()
    client.force_login(playlist.user)
    assert client.get(f"/api/library/settings/{playlist.id}/download/").status_code == 404


def test_other_users_cannot_download(client, playlist):
    url = f"/api/library/settings/{playlist.id}/download/"
    assert client.get(url).status_code == 401
    client.force_login(User.objects.create_user("other", password="secret"))
    assert client.get(url).status_code == 404


def _names(res):
    with zipfile.ZipFile(io.BytesIO(b"".join(res.streaming_content))) as zf:
        return sorted(zf.namelist())


def test_library_filters_apply_to_the_list_and_the_zip(client, playlist, tmp_path):
    features = {
        "a": (124, "A", "minor", [["House", "Tech House"], ["House", ""]]),
        "b": (128, "A", "major", [["House", ""], ["Rock", "Hardcore"]]),
        "c": (140, "F#", "minor", [["Techno", "Hard Techno"], ["Hard Dance", "Hardcore"]]),
    }
    for name, (bpm, key, mode, styles) in features.items():
        (tmp_path / f"{name}.mp3").write_bytes(b"audio")
        fp = AudioFingerprint.objects.create(bpm=bpm, key=key, mode=mode, styles=styles)
        TrackSource.objects.filter(track_id=name).update(fingerprint=fp)
    client.force_login(playlist.user)

    # "c" matches some filters but was never downloaded
    for query, listed, zipped in [
        ("genre=House", 2, ["a.mp3", "b.mp3"]),
        ("genre=House&subgenre=Tech House", 1, ["a.mp3"]),
        ("subgenre=Hardcore", 2, ["b.mp3"]),
        ("genre=Rock&subgenre=Hardcore", 1, ["b.mp3"]),
        ("key=Am", 1, ["a.mp3"]),
        ("key=A", 1, ["b.mp3"]),
        ("bpm_min=126", 2, ["b.mp3"]),
        ("genre=House&bpm_max=125&key=Am", 1, ["a.mp3"]),
    ]:
        data = client.get(f"/api/library/?{query}").json()
        assert (data["total"], data["downloadable"]) == (listed, len(zipped)), query
        assert data["genres"] == {"Hard Dance": ["Hardcore"], "House": ["Tech House"],
                                  "Rock": ["Hardcore"], "Techno": ["Hard Techno"]}
        assert str(tmp_path) not in str(data)
        assert _names(client.get(f"/api/library/download/?{query}")) == zipped, query

    assert client.get("/api/library/download/?genre=Techno").status_code == 404


def test_sorts_combine_and_put_unknown_values_last(client, playlist):
    features = {
        "a": (140.2, "C", "minor", [["Techno", "Hard Techno"]]),
        "b": (90, "A", "major", [["House", ""], ["Techno", "Dub Techno"]]),
        "d": (139.8, "A", "minor", [["House", "Tech House"]]),
    }
    d = TrackSource.objects.create(platform="soundcloud", track_id="d", title="d")
    LibraryEntry.objects.create(library_playlist=playlist, track_source=d, position=3)
    for name, (bpm, key, mode, styles) in features.items():
        fp = AudioFingerprint.objects.create(bpm=bpm, key=key, mode=mode, styles=styles)
        TrackSource.objects.filter(track_id=name).update(fingerprint=fp, duration_ms=bpm * 1000)
    client.force_login(playlist.user)

    for sort, expected in {  # "c" was never analysed; "a" and "d" are both shown as 140 BPM
        "": "abcd", "-title": "dcba", "unknown,-title": "dcba",
        "bpm": "badc", "-bpm": "adbc",
        "key": "bdac", "-key": "adbc",
        "genre": "bdac", "-genre": "abdc", "subgenre": "badc",
        "bpm,key": "bdac", "bpm,-key": "badc", "-bpm,key": "dabc",
        "genre,bpm": "bdac", "genre,-bpm": "dbac", "-bpm,genre": "dabc",
        "duration_ms": "badc", "platform,playlist,artist": "abcd",
    }.items():
        tracks = client.get("/api/library/", {"sort": sort}).json()["results"]
        assert "".join(t["sources"][0]["track_id"] for t in tracks) == expected, sort


def test_library_download_only_contains_own_tracks(client, playlist):
    assert client.get("/api/library/download/").status_code == 401
    client.force_login(User.objects.create_user("other", password="secret"))
    assert client.get("/api/library/download/").status_code == 404


def test_a_track_can_be_played_by_its_owner_only(client, playlist, tmp_path):
    ids = {ts.title: ts.id for ts in TrackSource.objects.all()}
    url = f"/api/library/tracks/{ids['a']}/audio/"
    assert client.get(url).status_code == 401

    client.force_login(User.objects.create_user("other", password="secret"))
    assert client.get(url).status_code == 404

    client.force_login(playlist.user)
    res = client.get(url)
    assert res.status_code == 200 and res["Content-Type"] == "audio/mpeg"
    assert b"".join(res.streaming_content) == b"audio"
    assert client.post(url).status_code == 405
    for title in "bc":  # file gone, never downloaded
        assert client.get(f"/api/library/tracks/{ids[title]}/audio/").status_code == 404


def test_the_list_says_which_source_owns_the_file(client, playlist, tmp_path):
    client.force_login(playlist.user)
    # Same song on YouTube, without a file: one row, whose file is the SoundCloud one
    youtube = TrackSource.objects.create(platform="youtube_publish", track_id="yt", title="a")
    LibraryEntry.objects.create(library_playlist=playlist, track_source=youtube, position=9)
    res = client.get("/api/library/")
    rows = {row["title"]: row for row in res.json()["results"]}
    assert len(rows["a"]["sources"]) == 2
    assert rows["a"]["audio_source_id"] == TrackSource.objects.get(track_id="a").id
    assert rows["c"]["audio_source_id"] is None
    assert str(tmp_path) not in res.content.decode()


def test_dj_data_is_private_to_each_user(client, playlist):
    ts = TrackSource.objects.get(track_id="a")
    url = f"/api/library/tracks/{ts.id}/dj/"
    put = lambda body: client.put(url, body, content_type="application/json")
    assert client.get(url).status_code == 401 and put({}).status_code == 401

    other = User.objects.create_user("other", password="secret")
    client.force_login(other)
    assert client.get(url).status_code == 404 and put({"trim": 1}).status_code == 404

    # Both users have the track in their library: each one keeps their own cues
    theirs = LibraryPlaylist.objects.create(
        user=other, source=SourceConnection.objects.create(user=other, source_type="soundcloud", name="sc"),
        playlist_id="2", playlist_name="Other", track_count=1,
    )
    LibraryEntry.objects.create(library_playlist=theirs, track_source=ts, position=0)
    assert client.get(url).json() == {"data": {}}
    assert put({"trim": 0.5}).status_code == 200

    client.force_login(playlist.user)
    assert client.get(url).json() == {"data": {}}
    cues = {"hotCues": {"A": {"at": 1.5, "name": "drop"}}}
    assert put({"trim": 1}).status_code == 200 and put(cues).status_code == 200
    assert client.get(url).json() == {"data": cues}
    assert DjTrack.objects.count() == 2

    assert put([1]).status_code == 400
    assert client.put(url, "{", content_type="application/json").status_code == 400
    assert put({"x": "y" * 70_000}).status_code == 413
    assert client.delete(url).status_code == 405
    assert client.get(url).json() == {"data": cues}


def test_match_filter_accepts_close_tempos_half_double_and_compatible_keys(client, playlist):
    for name, bpm, key, mode in (("a", 124, "A", "minor"), ("b", 62.5, "C", "major"), ("c", 140, "A", "minor")):
        fp = AudioFingerprint.objects.create(bpm=bpm, key=key, mode=mode)
        TrackSource.objects.filter(track_id=name).update(fingerprint=fp)
    client.force_login(playlist.user)
    titles = lambda **params: [r["title"] for r in client.get("/api/library/", params).json()["results"]]
    assert titles(match_bpm="126") == ["a", "b"]
    assert titles(match_bpm="126", match_keys="Am,Em") == ["a"]
    assert titles(match_keys="C") == ["b"]
    assert titles(match_bpm="junk") == ["a", "b", "c"]
