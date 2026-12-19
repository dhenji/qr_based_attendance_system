"""Unit cover for the face-embedding encryption-at-rest helper (D28/T9).

The envelope's contract is security-critical: AES-256-GCM with a fresh random
nonce per write, versioned magic/header, key version, and associated data bound
to the student id so a ciphertext cannot be transplanted between rows. Legacy
plaintext `FACEEMB1` rows remain readable only when a usable key is configured,
and every malformed, wrong-key, tampered, or unsupported value fails closed.
"""

from __future__ import annotations

import base64
import struct
from types import SimpleNamespace

import numpy as np
import pytest

from shared.face_embedding_crypto import (
    ENVELOPE_MAGIC,
    ENVELOPE_VERSION,
    NONCE_BYTES,
    FaceEmbeddingDecryptError,
    FaceEmbeddingFormatError,
    FaceEmbeddingKeyError,
    FaceEmbeddingKeyVersionError,
    decrypt_face_embedding,
    encrypt_face_embedding,
    face_embedding_key_version,
    is_encrypted_embedding,
    is_legacy_plaintext_embedding,
    load_face_embedding_key,
)
from shared.face_embeddings import HEADER_MAGIC, serialize_embedding

KEY = bytes(range(32))
KEY_B64 = base64.b64encode(KEY).decode("ascii")
OTHER_KEY_B64 = base64.b64encode(bytes(range(1, 33))).decode("ascii")
PLAINTEXT = serialize_embedding(
    np.ones(128, dtype=np.float32) * 0.1, algorithm="mobilefacenet-v1"
)
_ENVELOPE_HEADER = struct.Struct(">8sBI12s")


def _cfg(
    key: str = KEY_B64,
    version: int = 1,
    keys: dict[int, str] | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        face_embedding_encryption_key=key,
        face_embedding_encryption_key_version=version,
        face_embedding_encryption_keys=keys or {},
    )


def test_encrypt_round_trip_and_envelope_header() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=42, settings=_cfg())

    assert blob.startswith(ENVELOPE_MAGIC)
    assert PLAINTEXT not in blob
    assert is_encrypted_embedding(blob)
    assert not is_legacy_plaintext_embedding(blob)

    magic, version, key_version, nonce = _ENVELOPE_HEADER.unpack_from(blob)
    assert magic == ENVELOPE_MAGIC
    assert version == ENVELOPE_VERSION
    assert key_version == 1
    assert len(nonce) == NONCE_BYTES

    assert decrypt_face_embedding(blob, student_id=42, settings=_cfg()) == PLAINTEXT


def test_identical_embeddings_use_a_fresh_nonce_each_write() -> None:
    cfg = _cfg()
    first = encrypt_face_embedding(PLAINTEXT, student_id=42, settings=cfg)
    second = encrypt_face_embedding(PLAINTEXT, student_id=42, settings=cfg)

    first_nonce = _ENVELOPE_HEADER.unpack_from(first)[3]
    second_nonce = _ENVELOPE_HEADER.unpack_from(second)[3]
    assert first_nonce != second_nonce
    assert first != second
    assert decrypt_face_embedding(first, student_id=42, settings=cfg) == PLAINTEXT
    assert decrypt_face_embedding(second, student_id=42, settings=cfg) == PLAINTEXT


def test_key_version_is_written_and_checked() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg(version=7))

    assert _ENVELOPE_HEADER.unpack_from(blob)[2] == 7
    assert (
        decrypt_face_embedding(blob, student_id=1, settings=_cfg(version=7))
        == PLAINTEXT
    )
    with pytest.raises(FaceEmbeddingKeyVersionError):
        decrypt_face_embedding(blob, student_id=1, settings=_cfg(version=8))


def test_keyring_reads_old_and_active_versions_and_writes_active() -> None:
    keyring = {1: KEY_B64, 2: OTHER_KEY_B64}
    version_one = _cfg(version=1, keys=keyring)
    version_two = _cfg(version=2, key=KEY_B64, keys=keyring)

    old_blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=version_one)
    new_blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=version_two)

    assert face_embedding_key_version(old_blob) == 1
    assert face_embedding_key_version(new_blob) == 2
    assert (
        decrypt_face_embedding(old_blob, student_id=1, settings=version_two)
        == PLAINTEXT
    )
    assert (
        decrypt_face_embedding(new_blob, student_id=1, settings=version_one)
        == PLAINTEXT
    )
    # The keyring, not a lingering legacy single-key setting, supplies the
    # active key when both configuration forms are present.
    assert load_face_embedding_key(version_two) == (bytes(range(1, 33)), 2)


def test_keyring_missing_historical_version_fails_closed() -> None:
    old_blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg())
    new_keyring_only = _cfg(version=2, keys={2: OTHER_KEY_B64})

    with pytest.raises(FaceEmbeddingKeyVersionError):
        decrypt_face_embedding(old_blob, student_id=1, settings=new_keyring_only)
    with pytest.raises(FaceEmbeddingKeyVersionError):
        load_face_embedding_key(new_keyring_only, version=1)


def test_keyring_missing_active_version_fails_closed() -> None:
    with pytest.raises(FaceEmbeddingKeyError):
        load_face_embedding_key(_cfg(key="", version=2, keys={1: KEY_B64}))


def test_wrong_key_fails_authentication() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg())

    with pytest.raises(FaceEmbeddingDecryptError):
        decrypt_face_embedding(blob, student_id=1, settings=_cfg(key=OTHER_KEY_B64))


def test_tampered_ciphertext_and_tag_fail_closed() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg())
    tampered_tail = blob[:-1] + bytes([blob[-1] ^ 0x01])

    with pytest.raises(FaceEmbeddingDecryptError):
        decrypt_face_embedding(tampered_tail, student_id=1, settings=_cfg())

    # Flipping a nonce bit also invalidates the tag.
    tampered_nonce = bytearray(blob)
    tampered_nonce[_ENVELOPE_HEADER.size - 1] ^= 0x01
    with pytest.raises(FaceEmbeddingDecryptError):
        decrypt_face_embedding(bytes(tampered_nonce), student_id=1, settings=_cfg())


def test_student_id_is_bound_as_associated_data() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg())

    with pytest.raises(FaceEmbeddingDecryptError):
        decrypt_face_embedding(blob, student_id=2, settings=_cfg())


def test_unsupported_envelope_version_fails_closed() -> None:
    blob = bytearray(encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg()))
    blob[8] = ENVELOPE_VERSION + 1

    with pytest.raises(FaceEmbeddingFormatError):
        decrypt_face_embedding(bytes(blob), student_id=1, settings=_cfg())


def test_truncated_envelope_and_unknown_format_fail_closed() -> None:
    blob = encrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg())

    with pytest.raises(FaceEmbeddingFormatError):
        decrypt_face_embedding(blob[:20], student_id=1, settings=_cfg())
    with pytest.raises(FaceEmbeddingFormatError):
        decrypt_face_embedding(b"not-an-embedding", student_id=1, settings=_cfg())


def test_legacy_plaintext_remains_readable_with_a_key() -> None:
    assert is_legacy_plaintext_embedding(PLAINTEXT)
    assert not is_encrypted_embedding(PLAINTEXT)
    assert decrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg()) == PLAINTEXT


def test_legacy_read_still_requires_a_configured_key() -> None:
    with pytest.raises(FaceEmbeddingKeyError):
        decrypt_face_embedding(PLAINTEXT, student_id=1, settings=_cfg(key=""))


def test_encrypt_rejects_non_faceemb1_plaintext() -> None:
    with pytest.raises(FaceEmbeddingFormatError):
        encrypt_face_embedding(b"not-faceemb1", student_id=1, settings=_cfg())


def test_malformed_legacy_plaintext_fails_closed() -> None:
    malformed = HEADER_MAGIC + b"legacy-garbage"
    with pytest.raises(FaceEmbeddingFormatError):
        decrypt_face_embedding(malformed, student_id=1, settings=_cfg())
    with pytest.raises(FaceEmbeddingFormatError):
        decrypt_face_embedding(PLAINTEXT[:-4], student_id=1, settings=_cfg())
    with pytest.raises(FaceEmbeddingFormatError):
        encrypt_face_embedding(malformed, student_id=1, settings=_cfg())


@pytest.mark.parametrize(
    ("key", "version"),
    [
        ("", 1),
        ("   ", 1),
        ("not base64!", 1),
        (base64.b64encode(b"short").decode("ascii"), 1),
        (KEY_B64, 0),
        (KEY_B64, -1),
        (KEY_B64, 0x100000000),
        (KEY_B64, True),
    ],
)
def test_invalid_key_configuration_raises_key_error(key: str, version: int) -> None:
    with pytest.raises(FaceEmbeddingKeyError):
        load_face_embedding_key(_cfg(key=key, version=version))


def test_key_loader_accepts_b64_32_bytes() -> None:
    assert load_face_embedding_key(_cfg()) == (KEY, 1)
