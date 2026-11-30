"""Supabase access-token verification for the endpoints that cost money.

Why this file exists at all: /uploadfile, /ask, /api/document/ask and the
YouTube import spin up OCR, ASR and embedding calls that are billed per use.
The frontend now sends a signed-out visitor to /register, but a redirect is a
courtesy, not a wall -- anyone can still POST to the API directly. So the same
rule is enforced here, where the real work happens.

Verification is done against the project's JWKS with `cryptography`, which the
image already ships for google-auth. No PyJWT, no new dependency, no rebuild
cost for a library that would do the same two hundred lines less clearly.
"""

import base64
import hashlib
import hmac
import json
import os
import threading
import time

import requests
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import BaseHTTPMiddleware

import compliance

JWKS_URL = os.getenv("SUPABASE_JWKS_URL", "").strip()
JWT_SECRET = os.getenv("SUPABASE_JWT_SECRET", "").strip()
AUDIENCE = os.getenv("SUPABASE_JWT_AUDIENCE", "authenticated").strip()
ISSUER = os.getenv("SUPABASE_URL", "").strip().rstrip("/") + "/auth/v1"

# The gate is useless if it fails open because a JWKS fetch was slow, and
# worse than useless if it fails closed on every request. One long-lived
# cache, refreshed on a miss (key rotation) and on a staleness timeout.
_JWKS_TTL = 3600
_jwks = {"keys": {}, "fetched": 0.0}
_jwks_lock = threading.Lock()


class AuthError(Exception):
    """A token we cannot accept, with a message short enough to return."""


def _b64url(raw: str) -> bytes:
    pad = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode(raw + pad)


def _split(token: str):
    parts = token.split(".")
    if len(parts) != 3:
        raise AuthError("Malformed token.")
    try:
        header = json.loads(_b64url(parts[0]))
        claims = json.loads(_b64url(parts[1]))
        signature = _b64url(parts[2])
    except Exception as exc:  # noqa: BLE001 - any decode failure is the same 401
        raise AuthError("Malformed token.") from exc
    if not isinstance(header, dict) or not isinstance(claims, dict):
        raise AuthError("Malformed token.")
    signing_input = f"{parts[0]}.{parts[1]}".encode("ascii")
    return header, claims, signature, signing_input


def _public_key_from_jwk(jwk: dict):
    kty = jwk.get("kty")
    if kty == "EC" and jwk.get("crv") == "P-256":
        numbers = ec.EllipticCurvePublicNumbers(
            int.from_bytes(_b64url(jwk["x"]), "big"),
            int.from_bytes(_b64url(jwk["y"]), "big"),
            ec.SECP256R1(),
        )
        return numbers.public_key()
    if kty == "RSA":
        numbers = rsa.RSAPublicNumbers(
            int.from_bytes(_b64url(jwk["e"]), "big"),
            int.from_bytes(_b64url(jwk["n"]), "big"),
        )
        return numbers.public_key()
    raise AuthError(f"Unsupported signing key ({kty}).")


def _fetch_jwks(force: bool = False) -> dict:
    if not JWKS_URL:
        raise AuthError("Token verification is not configured.")
    now = time.time()
    with _jwks_lock:
        fresh = now - _jwks["fetched"] < _JWKS_TTL
        if _jwks["keys"] and fresh and not force:
            return _jwks["keys"]
        try:
            response = requests.get(JWKS_URL, timeout=10)
            response.raise_for_status()
            payload = response.json()
        except Exception as exc:  # noqa: BLE001
            if _jwks["keys"]:
                # Stale keys beat a locked door: the JWKS endpoint being down
                # is not a user's problem, and rotation is slower than an hour.
                return _jwks["keys"]
            raise AuthError("Could not reach the key set.") from exc
        keys = {}
        for jwk in payload.get("keys", []):
            kid = jwk.get("kid")
            if not kid:
                continue
            try:
                keys[kid] = _public_key_from_jwk(jwk)
            except AuthError:
                continue
        if not keys:
            raise AuthError("No usable signing keys.")
        _jwks.update({"keys": keys, "fetched": now})
        return keys


def _verify_signature(header: dict, signature: bytes, signing_input: bytes) -> None:
    alg = header.get("alg")
    kid = header.get("kid")

    if alg == "HS256":
        if not JWT_SECRET:
            raise AuthError("Unsupported token algorithm.")
        expected = hmac.new(JWT_SECRET.encode(), signing_input, hashlib.sha256).digest()
        if not hmac.compare_digest(expected, signature):
            raise AuthError("Invalid token signature.")
        return

    keys = _fetch_jwks()
    key = keys.get(kid)
    if key is None:
        key = _fetch_jwks(force=True).get(kid)
    if key is None:
        raise AuthError("Unknown signing key.")

    try:
        if alg == "ES256":
            # JWS ES256 carries the raw r||s pair, not a DER sequence.
            if len(signature) != 64:
                raise AuthError("Invalid token signature.")
            r = int.from_bytes(signature[:32], "big")
            s = int.from_bytes(signature[32:], "big")
            key.verify(encode_dss_signature(r, s), signing_input, ec.ECDSA(hashes.SHA256()))
        elif alg == "RS256":
            key.verify(signature, signing_input, padding.PKCS1v15(), hashes.SHA256())
        else:
            raise AuthError("Unsupported token algorithm.")
    except InvalidSignature as exc:
        raise AuthError("Invalid token signature.") from exc


def _expected_issuer() -> str:
    """The issuer this project's tokens must carry, or "" when we cannot know.

    Derived rather than hardcoded: SUPABASE_URL when it is set, otherwise the
    JWKS address with the well-known suffix removed, which is the same value
    spelled differently. An unknown issuer is not a reason to lock everyone out
    of their own account, so enforcement is conditional on knowing it.
    """
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    if url:
        return f"{url}/auth/v1"
    jwks = os.getenv("SUPABASE_JWKS_URL", "").strip()
    marker = "/.well-known/jwks.json"
    if jwks.endswith(marker):
        return jwks[: -len(marker)]
    return ""


def _check_claims(claims: dict) -> None:
    now = int(time.time())
    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or exp <= now:
        raise AuthError("Token has expired.")

    aud = claims.get("aud")
    audiences = aud if isinstance(aud, list) else [aud]
    if AUDIENCE not in [a for a in audiences if a]:
        raise AuthError("Token is for another audience.")

    if not claims.get("sub"):
        raise AuthError("Token has no subject.")

    # A token minted by another project or by the service role must not become a
    # user here. The signature check already covers "who signed it", so this is
    # the second half: "signed for whom".
    role = claims.get("role")
    if role and str(role) != "authenticated":
        raise AuthError("Token is not a user token.")
    expected = _expected_issuer()
    if expected and str(claims.get("iss") or "") != expected:
        raise AuthError("Token is from another issuer.")


def verify_token(token: str) -> dict:
    """Return the claims, or raise AuthError. Never returns None."""
    header, claims, signature, signing_input = _split(token)
    _verify_signature(header, signature, signing_input)
    _check_claims(claims)
    return claims


# Normalised path -> protected. "/api" is stripped first, because Caddy already
# removes one prefix from the public URL while some routes are declared with
# "/api" inside the app: the same door has to be recognised either way.
_PROTECTED = {
    "/consent",
    "/chat",
    "/conversations",
    "/videos",
    "/account",
    "/account/export",
    "/uploadfile",
    "/download-youtube",
    "/ask",
    "/get-upload-url",
    "/upload-document",
    "/process-video",
    "/document/ask",
    "/document/ask/stream",
    "/document/quiz",
    "/document/flashcards",
    "/document/notes",
}

# Media elements load these straight into a <video> or an <a download>, where a
# JS-added Authorization header is not an option, so they stay open. They are
# guarded by unguessable keys instead -- and by not costing anything to serve.
_OPEN_PREFIXES = (
    "/api/video-stream",
    "/api/document-stream",
    "/api/document-file",
    "/video-frames",
    "/uploads",
    "/audio",
    "/frames",
    "/health",
)


def _normalise(path: str) -> str:
    path = path.rstrip("/") or "/"
    if path == "/api":
        return "/"
    if path.startswith("/api/"):
        return path[4:]
    return path


# The open list in the shape requests actually arrive in, so a media URL is
# never mistaken for the document API it shares a stem with.
_OPEN_NORMALISED = tuple(_normalise(prefix) for prefix in _OPEN_PREFIXES)


# Whole families, so a /document/... route added next month is not born
# unprotected. "/documents" (the library) and "/document/<id>" (one document)
# share the stem. The rest are routes that leak someone's state without a
# token: job progress carries file names and errors, the counters describe
# everyone's usage, and the debug dumps are transcripts.
_PROTECTED_PREFIXES = ("/document", "/upload-status", "/metrics", "/debug")

# Everything that sends a user's content to a provider outside the EU. Without
# the user's explicit consent to that transfer (privacy policy, section 5) these
# answer 403 with code=consent_required and the app shows the consent dialog.
_CONSENT_REQUIRED = {
    "/uploadfile",
    "/download-youtube",
    "/ask",
    "/get-upload-url",
    "/upload-document",
    "/process-video",
    "/document/ask",
    "/document/ask/stream",
    "/document/quiz",
    "/document/flashcards",
    "/document/notes",
}


def _is_protected(method: str, path: str) -> bool:
    if method == "OPTIONS":
        return False
    # Both lists are compared in the same shape. The proxy strips /api before
    # forwarding, so /api/document-stream/x.pdf arrives as
    # /document-stream/x.pdf -- which used to look like "/document..." and was
    # refused with a 401 the browser showed as a broken player. Normalising
    # both sides is what tells a media URL apart from a document one.
    normalised = _normalise(path)
    if any(normalised.startswith(prefix) for prefix in _OPEN_NORMALISED):
        return False
    if normalised in _PROTECTED:
        return True
    # startswith without a separator: "/documents" (the library) and
    # "/document/<id>" (one document) share the stem, and a trailing-slash
    # comparison would have let the library through unprotected.
    return any(normalised.startswith(prefix) for prefix in _PROTECTED_PREFIXES)


# --- media URLs the browser loads on its own --------------------------------
# An <iframe src> or a <video src> cannot carry an Authorization header, so the
# document proxy has to accept something else. The file_url handed to the viewer
# is minted by an authenticated request and carries an expiring signature: the
# URL proves the server issued it to a real account, and it stops working in a
# few hours. A header, when there is one, still wins -- the signature is the
# exception for the one case that cannot send headers, not a second door.
MEDIA_URL_TTL = 6 * 3600


def _media_secret() -> bytes:
    """The key that signs a media URL, or a loud failure.

    Empty used to mean "sign with nothing", which is the same as publishing the
    signing key: anyone could mint expires+sig for any document. A misconfigured
    server must refuse to sign rather than hand out forgeable links.
    """
    value = (os.getenv("R2_SCOPE_SECRET") or "").strip() or (
        os.getenv("SUPABASE_SECRET_KEY") or ""
    ).strip()
    if not value:
        raise RuntimeError("No media signing secret: set R2_SCOPE_SECRET.")
    return value.encode("utf-8")


def _media_sig(doc_id: str, expires: int) -> str:
    message = f"media:{doc_id}:{int(expires)}".encode("utf-8")
    return hmac.new(_media_secret(), message, hashlib.sha256).hexdigest()[:32]


def sign_media(doc_id: str, ttl: int = MEDIA_URL_TTL) -> str:
    """The query fragment that makes one document URL loadable without headers."""
    expires = int(time.time()) + int(ttl)
    return f"expires={expires}&sig={_media_sig(doc_id, expires)}"


def media_signature_valid(doc_id: str, expires, sig: str) -> bool:
    if not doc_id or not sig:
        return False
    try:
        expires = int(expires)
    except (TypeError, ValueError):
        return False
    if expires < time.time():
        return False
    try:
        expected = _media_sig(doc_id, expires)
    except RuntimeError:
        return False
    return hmac.compare_digest(expected, str(sig).strip().lower())


# The same idea for a media URL keyed by the object key instead of a doc id.
# <video src> and <iframe src> cannot carry an Authorization header, so the URL
# itself has to prove that an authenticated request minted it. The key alone is
# a capability that never expires; this is the capability with a clock on it.
def _key_sig(file_key: str, expires: int) -> str:
    message = f"media-key:{file_key}:{int(expires)}".encode("utf-8")
    return hmac.new(_media_secret(), message, hashlib.sha256).hexdigest()[:32]


def sign_key(file_key: str, ttl: int = MEDIA_URL_TTL) -> str:
    """The query fragment that makes one object URL loadable without headers."""
    expires = int(time.time()) + int(ttl)
    return f"expires={expires}&sig={_key_sig(file_key, expires)}"


def key_signature_valid(file_key: str, expires, sig: str) -> bool:
    if not file_key or not sig:
        return False
    try:
        expires = int(expires)
    except (TypeError, ValueError):
        return False
    if expires < time.time():
        return False
    try:
        expected = _key_sig(file_key, expires)
    except RuntimeError:
        return False
    return hmac.compare_digest(expected, str(sig).strip().lower())


def _reject(detail: str) -> JSONResponse:
    return JSONResponse(
        {"detail": detail},
        status_code=401,
        headers={"WWW-Authenticate": "Bearer"},
    )


# --- cost control ------------------------------------------------------------
# Requests that reach a paid provider, and how many of them one account may make
# in a window. A sliding window per account is enough here: it needs no Redis,
# it is exact for the two or three processes this app runs, and the worst case
# of two processes each allowing the limit is still a bound.
_RATE_SCOPES = (
    ("/ask", 20, 60),
    ("/document/ask", 20, 60),
    ("/chat", 30, 60),
    ("/document/quiz", 8, 60),
    ("/document/flashcards", 8, 60),
    ("/document/notes", 8, 60),
    ("/uploadfile", 8, 600),
    ("/upload-document", 8, 600),
    ("/process-video", 8, 600),
    ("/download-youtube", 6, 600),
)

_rate_buckets: dict[tuple[str, str], list[float]] = {}
_rate_lock = threading.Lock()


def _rate_limited(user_id: str, path: str) -> int:
    """Seconds to wait when this account is over its limit, else 0."""
    if not user_id:
        return 0
    normalised = _normalise(path)
    scope = next(
        (entry for entry in _RATE_SCOPES if normalised.startswith(entry[0])), None
    )
    if scope is None:
        return 0
    prefix, limit, window = scope
    now = time.time()
    key = (str(user_id), prefix)
    with _rate_lock:
        if len(_rate_buckets) > 4096:  # a long-lived process, not a leak
            for stale in [
                name for name, hits in _rate_buckets.items() if not hits or now - hits[-1] > 3600
            ]:
                _rate_buckets.pop(stale, None)
        hits = _rate_buckets.setdefault(key, [])
        cutoff = now - window
        while hits and hits[0] < cutoff:
            hits.pop(0)
        if len(hits) >= limit:
            return max(1, int(window - (now - hits[0])) + 1)
        hits.append(now)
    return 0


class AuthGateMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if request.method == "OPTIONS":
            return await call_next(request)

        protected = _is_protected(request.method, request.url.path)
        header = request.headers.get("authorization", "")
        offered = header.lower().startswith("bearer ")

        if not protected and not offered:
            return await call_next(request)

        if not offered:
            # Only a protected route can get here: an open one without a token
            # is none of this middleware's business.
            return _reject("Sign in to use this feature.")

        try:
            claims = await run_in_threadpool(verify_token, header[7:].strip())
        except AuthError as exc:
            if not protected:
                # An open route with a stale token still serves: the token is
                # not what protects it, and refusing here would break playback
                # in a tab whose session quietly expired.
                return await call_next(request)
            return _reject(str(exc))

        request.state.user = claims
        request.state.user_id = claims.get("sub")

        # Nothing else stands between one signed-in account and the provider
        # bill. A loop of full-document summaries is real money, and the app is
        # a handful of students, not a hardened multi-tenant product: twenty
        # questions a minute is far more than a person asks and far less than a
        # script. The limit lives here because every expensive route passes
        # through this one gate, in both /api spellings.
        retry_after = _rate_limited(request.state.user_id, request.url.path)
        if retry_after:
            return JSONResponse(
                {
                    "detail": f"Too many requests. Try again in {retry_after} seconds.",
                    "code": "rate_limited",
                },
                status_code=429,
                headers={"Retry-After": str(retry_after)},
            )

        if request.method != "OPTIONS" and _normalise(request.url.path) in _CONSENT_REQUIRED:
            try:
                allowed = await run_in_threadpool(
                    compliance.has_transfer_consent, request.state.user_id
                )
            except compliance.ConsentUnavailable:
                return JSONResponse(
                    {"detail": "Consent service is unavailable. Try again shortly."},
                    status_code=503,
                )
            if not allowed:
                return JSONResponse(
                    {
                        "detail": "Your consent is needed before your files can be processed.",
                        "code": "consent_required",
                    },
                    status_code=403,
                )

        return await call_next(request)
