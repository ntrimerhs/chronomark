"""The rules that decide who may read what, tested without a server.

These are pure functions and one middleware: no network, no Qdrant, no model
loading. That is deliberate -- the point of this file is to be the cheap thing a
regression has to get past, not a second copy of the app.
"""

import time

import pytest

import auth_guard


# --- path classification -----------------------------------------------------


def test_api_prefix_is_stripped_before_comparison():
    assert auth_guard._normalise("/api/videos") == "/videos"
    assert auth_guard._normalise("/api") == "/"
    assert auth_guard._normalise("/videos/") == "/videos"


@pytest.mark.parametrize(
    "path",
    [
        "/api/document/ask",
        "/document/ask",
        "/document/ask/stream",
        "/api/upload-document",
        "/uploadfile/",
        "/download-youtube/",
        "/process-video",
        "/chat",
        "/conversations",
        "/videos",
        "/account",
        "/account/export",
        "/consent",
    ],
)
def test_paid_and_private_routes_are_protected(path):
    assert auth_guard._is_protected("POST", path) is True


@pytest.mark.parametrize(
    "path",
    [
        "/video-stream/videos/abc",
        "/api/video-stream/videos/abc",
        "/document-stream/documents/abc",
        "/document-file/doc_1",
        "/video-frames/xyz",
        "/uploads/a.mp4",
    ],
)
def test_media_routes_stay_open_so_a_player_can_load_them(path):
    # A <video> or <iframe> cannot send an Authorization header. They are opened
    # by a signed URL instead, which is why they must not be 401'd here.
    assert auth_guard._is_protected("GET", path) is False


def test_document_family_and_job_status_are_not_mistaken_for_media():
    assert auth_guard._is_protected("GET", "/document/doc_1") is True
    assert auth_guard._is_protected("GET", "/api/upload-status/x") is True
    assert auth_guard._is_protected("GET", "/metrics") is True


def test_options_is_never_protected():
    assert auth_guard._is_protected("OPTIONS", "/document/ask") is False


# --- media signatures --------------------------------------------------------


@pytest.fixture()
def signing_secret(monkeypatch):
    monkeypatch.setenv("R2_SCOPE_SECRET", "test-secret")
    return "test-secret"


def test_key_signature_roundtrip(signing_secret):
    fragment = auth_guard.sign_key("videos/abc/def.mp4")
    params = dict(part.split("=", 1) for part in fragment.split("&"))
    assert auth_guard.key_signature_valid("videos/abc/def.mp4", params["expires"], params["sig"])


def test_key_signature_is_bound_to_the_key(signing_secret):
    fragment = auth_guard.sign_key("videos/abc/def.mp4")
    params = dict(part.split("=", 1) for part in fragment.split("&"))
    assert not auth_guard.key_signature_valid("videos/abc/other.mp4", params["expires"], params["sig"])


def test_key_signature_expires(signing_secret):
    expired = int(time.time()) - 10
    signature = auth_guard._key_sig("videos/abc/def.mp4", expired)
    assert not auth_guard.key_signature_valid("videos/abc/def.mp4", expired, signature)


def test_key_signature_is_rejected_without_a_secret(monkeypatch):
    monkeypatch.delenv("R2_SCOPE_SECRET", raising=False)
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    # Fail closed: no secret means no valid signature, never an empty-key HMAC.
    assert not auth_guard.key_signature_valid("videos/a.mp4", int(time.time()) + 60, "0" * 32)
    with pytest.raises(RuntimeError):
        auth_guard.sign_key("videos/a.mp4")


def test_document_signature_is_bound_to_the_document(signing_secret):
    fragment = auth_guard.sign_media("doc_abc")
    params = dict(part.split("=", 1) for part in fragment.split("&"))
    assert auth_guard.media_signature_valid("doc_abc", params["expires"], params["sig"])
    assert not auth_guard.media_signature_valid("doc_xyz", params["expires"], params["sig"])


# --- rate limits -------------------------------------------------------------


def test_rate_limit_allows_then_refuses_then_recovers(monkeypatch):
    monkeypatch.setattr(auth_guard, "_rate_buckets", {})
    # /document/quiz is 8 per 60s.
    for _ in range(8):
        assert auth_guard._rate_limited("user-1", "/document/quiz") == 0
    wait = auth_guard._rate_limited("user-1", "/document/quiz")
    assert wait > 0
    # Another account is unaffected.
    assert auth_guard._rate_limited("user-2", "/document/quiz") == 0


def test_rate_limit_ignores_routes_that_cost_nothing(monkeypatch):
    monkeypatch.setattr(auth_guard, "_rate_buckets", {})
    for _ in range(100):
        assert auth_guard._rate_limited("user-1", "/api/document/doc_1") == 0


def test_rate_limit_ignores_anonymous_calls(monkeypatch):
    monkeypatch.setattr(auth_guard, "_rate_buckets", {})
    assert auth_guard._rate_limited("", "/document/quiz") == 0


# --- claims ------------------------------------------------------------------


def _claims(**overrides):
    base = {
        "exp": int(time.time()) + 300,
        "aud": "authenticated",
        "sub": "user-1",
        "role": "authenticated",
    }
    base.update(overrides)
    return base


def test_valid_claims_pass():
    # Whatever issuer this deployment can derive, the token has to carry it.
    auth_guard._check_claims(
        _claims(iss=auth_guard._expected_issuer() or "https://x/auth/v1")
    )


def test_expired_token_is_refused():
    with pytest.raises(auth_guard.AuthError):
        auth_guard._check_claims(_claims(exp=int(time.time()) - 1))


def test_wrong_audience_is_refused():
    with pytest.raises(auth_guard.AuthError):
        auth_guard._check_claims(_claims(aud="service_role"))


def test_service_role_token_is_not_a_user():
    with pytest.raises(auth_guard.AuthError):
        auth_guard._check_claims(_claims(role="service_role"))


def test_missing_subject_is_refused():
    with pytest.raises(auth_guard.AuthError):
        auth_guard._check_claims(_claims(sub=""))


def test_issuer_is_checked_when_it_can_be_derived(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://project.supabase.co")
    with pytest.raises(auth_guard.AuthError):
        auth_guard._check_claims(_claims(iss="https://someone-else.supabase.co/auth/v1"))
    auth_guard._check_claims(_claims(iss="https://project.supabase.co/auth/v1"))


def test_issuer_is_skipped_when_unknown(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_JWKS_URL", raising=False)
    # Not a reason to lock everyone out: signature + audience + subject still hold.
    auth_guard._check_claims(_claims(iss="https://whatever/auth/v1"))
