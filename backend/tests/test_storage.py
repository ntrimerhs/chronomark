"""Storage keys, ownership scoping and the video registry's bookkeeping.

Pure filesystem and string logic: no S3 client is created, no upload happens.
"""

import json
import os

import pytest

from services import r2_service, user_scope, video_registry


# --- file keys ---------------------------------------------------------------


def test_a_scoped_key_is_accepted():
    key = "videos/" + "a" * 24 + "/file.mp4"
    assert r2_service.validate_file_key(key) == key


@pytest.mark.parametrize(
    "key",
    [
        "videos/../../etc/passwd",
        "documents/..%2f..%2fetc/passwd",
        "/etc/passwd",
        "secrets/../documents/x.pdf",
        "videos/" + "a" * 24 + "/../x.pdf",
        "",
    ],
)
def test_traversal_and_unscoped_keys_are_rejected(key):
    with pytest.raises(ValueError):
        r2_service.validate_file_key(key)


def test_a_key_without_an_owner_directory_is_not_owned_by_anyone(monkeypatch):
    monkeypatch.setenv("R2_SCOPE_SECRET", "test-secret")
    assert user_scope.owns("videos", "user-1", "videos/file.mp4") is False


def test_ownership_is_per_account(tmp_path, monkeypatch):
    monkeypatch.setenv("R2_SCOPE_SECRET", "test-secret")
    mine = user_scope.directory("videos", "user-1")
    other = user_scope.directory("videos", "user-2")
    assert mine != other
    assert user_scope.owns("videos", "user-1", f"{mine}file.mp4") is True
    assert user_scope.owns("videos", "user-2", f"{mine}file.mp4") is False


def test_scoping_refuses_to_run_without_a_secret(monkeypatch):
    # A real backend/.env on the machine would put the secret straight back.
    monkeypatch.setattr(user_scope, "load_dotenv", lambda *args, **kwargs: None)
    monkeypatch.delenv("R2_SCOPE_SECRET", raising=False)
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    # One directory for everybody is worse than a loud failure.
    with pytest.raises(RuntimeError):
        user_scope.directory("videos", "user-1")


# --- video registry ----------------------------------------------------------


def test_registry_marks_a_missing_file_once(tmp_path, monkeypatch):
    monkeypatch.setattr(video_registry, "REGISTRY_DIR", tmp_path)
    video_registry.register("u_1_video", "owner-1", "videos/" + "a" * 24 + "/f.mp4")
    assert "file_expired_at" not in video_registry.get("u_1_video")

    video_registry.mark_file_expired("u_1_video")
    record = json.loads((tmp_path / "u_1_video.json").read_text(encoding="utf-8"))
    assert "file_expired_at" in record

    first = record["file_expired_at"]
    video_registry.mark_file_expired("u_1_video")
    record = json.loads((tmp_path / "u_1_video.json").read_text(encoding="utf-8"))
    # Idempotent: the flag is not rewritten on every listing.
    assert record["file_expired_at"] == first


def test_registry_ignores_an_unknown_video(tmp_path, monkeypatch):
    monkeypatch.setattr(video_registry, "REGISTRY_DIR", tmp_path)
    video_registry.mark_file_expired("does-not-exist")
    assert not os.path.exists(tmp_path / "does-not-exist.json")


def test_registry_ids_are_scoped_by_account(monkeypatch):
    monkeypatch.setenv("R2_SCOPE_SECRET", "test-secret")
    first = video_registry.scoped_id("user-1", "yt_abc")
    second = video_registry.scoped_id("user-2", "yt_abc")
    assert first != second
    assert first.endswith("_yt_abc")
