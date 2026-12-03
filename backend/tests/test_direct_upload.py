"""Signing part URLs for a browser that uploads straight to the bucket.

The direct path hands write access to the client for a few minutes, so what the
signature covers, and what it refuses to cover, is the security-relevant part of
it. Nothing here talks to R2: the client is a double that records what it was
asked to sign.
"""

import pytest

import main
from services import r2_service

SCOPED_KEY = "videos/" + "a" * 24 + "/lecture.mp4"
MIB = 1024 * 1024


class RecordingClient:
    def __init__(self):
        self.calls = []

    def generate_presigned_url(self, operation, Params=None, ExpiresIn=None):
        self.calls.append((operation, Params, ExpiresIn))
        return f"https://r2.test/{operation}?part={Params['PartNumber']}&sig=deadbeef"


@pytest.fixture()
def signing_client(monkeypatch):
    client = RecordingClient()
    monkeypatch.setattr(r2_service, "_client", client)
    monkeypatch.setattr(r2_service, "R2_BUCKET_NAME", "chronomark")
    return client


# --- what gets signed --------------------------------------------------------


def test_one_presigned_put_per_requested_part(signing_client):
    signed = r2_service.presign_upload_parts(SCOPED_KEY, "upload-abc", [1, 2, 3])

    assert [entry["part"] for entry in signed] == [1, 2, 3]
    assert all(entry["url"].startswith("https://r2.test/upload_part") for entry in signed)
    assert len(signing_client.calls) == 3


def test_the_signature_is_pinned_to_this_upload_and_this_part(signing_client):
    r2_service.presign_upload_parts(SCOPED_KEY, "upload-abc", [7], expires_in=900)

    operation, params, expires = signing_client.calls[0]
    assert operation == "upload_part"
    assert params == {
        "Bucket": "chronomark",
        "Key": SCOPED_KEY,
        "UploadId": "upload-abc",
        "PartNumber": 7,
    }
    assert expires == 900


def test_a_part_is_never_signed_outside_the_videos_and_documents_roots(signing_client):
    with pytest.raises(ValueError):
        r2_service.presign_upload_parts("secrets/lecture.mp4", "upload-abc", [1])
    with pytest.raises(ValueError):
        r2_service.presign_upload_parts("videos/../etc/passwd", "upload-abc", [1])
    assert signing_client.calls == []


@pytest.mark.parametrize(
    "part_numbers",
    [[], [0], [-1], [10001], ["one"]],
)
def test_impossible_part_numbers_are_refused(signing_client, part_numbers):
    with pytest.raises(ValueError):
        r2_service.presign_upload_parts(SCOPED_KEY, "upload-abc", part_numbers)
    assert signing_client.calls == []


def test_an_empty_upload_id_signs_nothing(signing_client):
    # Without it the signature would cover an upload anyone could name.
    with pytest.raises(ValueError):
        r2_service.presign_upload_parts(SCOPED_KEY, "   ", [1])
    assert signing_client.calls == []


@pytest.mark.parametrize("expires_in", [0, -5, 59, 604801])
def test_url_lifetimes_stay_short_and_bounded(signing_client, expires_in):
    with pytest.raises(ValueError):
        r2_service.presign_upload_parts(SCOPED_KEY, "upload-abc", [1], expires_in=expires_in)
    assert signing_client.calls == []


# --- how the parts are cut ---------------------------------------------------


def test_parts_are_large_enough_for_the_bucket():
    # S3 and R2 both refuse a non-final part under 5 MiB, and every part but the
    # last must be the same size. 32 MiB leaves room on both counts.
    assert main.UPLOAD_DIRECT_PART_BYTES >= 5 * MIB
    assert main.UPLOAD_DIRECT_PART_BYTES % MIB == 0


def test_a_four_gigabyte_lecture_stays_within_the_part_ceiling():
    # The advertised maximum has to fit in MAX_UPLOAD_PARTS with room to spare.
    assert main.MAX_VIDEO_BYTES // main.UPLOAD_DIRECT_PART_BYTES < main.MAX_UPLOAD_PARTS


def test_signed_urls_outlive_one_part_of_a_slow_connection():
    # A URL is fetched just before it is used, so it only has to survive the part
    # it was signed for -- but that part may take minutes on a bad line.
    assert main.UPLOAD_DIRECT_URL_TTL >= 600


# --- an upload that is not open ----------------------------------------------


def test_an_unknown_upload_handle_is_a_404_not_a_new_upload():
    with pytest.raises(main.HTTPException) as raised:
        main._load_upload_session("f" * 30)
    assert raised.value.status_code == 404


def test_a_handle_can_never_escape_the_sessions_directory():
    # The handle becomes a file name, so anything path-shaped is stripped first.
    path = main._upload_session_path("../../etc/passwd")
    assert path.parent == main.UPLOAD_SESSIONS_DIR
    assert path.name == "etcpasswd.json"
