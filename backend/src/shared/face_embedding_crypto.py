"""Authenticated encryption for face embeddings stored in the database.

The serialized `FACEEMB1` embedding is wrapped in a versioned AES-256-GCM
envelope before it is written to `students.face_embedding`. The envelope binds
the ciphertext to the student row id through AEAD associated data, so a blob
cannot be moved from one student to another without failing authentication.

Legacy plaintext `FACEEMB1` rows remain readable during rollout; new writes
always use the encrypted envelope. Reads select a key from the configured
versioned keyring, or the backward-compatible single-key setting. A usable key
is required even for legacy reads, so a deployment without one fails closed
instead of silently accepting plaintext.

The configured keyring supports reads of historical key versions while one
active version is used for new writes. Operators retain older keys until stored
rows and backup-restore requirements no longer need them.
"""

from __future__ import annotations

import base64
import binascii
import os
import struct

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import SecretStr

from core.config import Settings, get_settings

from shared.face_embeddings import (
    HEADER_MAGIC,
    HEADER_STRUCT,
    FaceEmbeddingError,
    deserialize_embedding,
)

ENVELOPE_MAGIC = b"FACEENC1"
ENVELOPE_VERSION = 1
NONCE_BYTES = 12
TAG_BYTES = 16
KEY_BYTES = 32

# magic, envelope version, key version, nonce
_ENVELOPE_HEADER = struct.Struct(">8sBI12s")
_STUDENT_ID = struct.Struct(">Q")


class FaceEmbeddingCryptoError(Exception):
    """Base class for face-embedding encryption and decryption failures."""


class FaceEmbeddingKeyError(FaceEmbeddingCryptoError):
    """The configured embedding key is missing, malformed, or mis-versioned."""


class FaceEmbeddingKeyVersionError(FaceEmbeddingCryptoError):
    """An envelope names a key version absent from the configured keyring."""


class FaceEmbeddingDecryptError(FaceEmbeddingCryptoError):
    """Ciphertext failed authentication (wrong key, tampering, or truncation)."""


class FaceEmbeddingFormatError(FaceEmbeddingCryptoError):
    """The stored blob is not a supported plaintext or encrypted format."""


def load_face_embedding_key(
    settings: Settings | None = None,
    *,
    version: int | None = None,
) -> tuple[bytes, int]:
    """Return the active key, or the configured key for a stored version.

    A non-empty versioned keyring is authoritative. When no keyring is
    configured, the legacy single-key setting remains the active key and can
    decrypt only envelopes with its configured version.
    """

    cfg = settings or get_settings()
    active_version = getattr(cfg, "face_embedding_encryption_key_version", 0)
    if (
        isinstance(active_version, bool)
        or not isinstance(active_version, int)
        or not 1 <= active_version <= 0xFFFFFFFF
    ):
        raise FaceEmbeddingKeyError(
            "FACE_EMBEDDING_ENCRYPTION_KEY_VERSION must be a positive 32-bit integer"
        )

    target_version = active_version if version is None else version
    if (
        isinstance(target_version, bool)
        or not isinstance(target_version, int)
        or not 1 <= target_version <= 0xFFFFFFFF
    ):
        raise FaceEmbeddingKeyVersionError("invalid face embedding key version")

    configured_keys = getattr(cfg, "face_embedding_encryption_keys", None) or {}
    if configured_keys:
        raw_value = configured_keys.get(target_version)
        if raw_value is None:
            if target_version == active_version:
                raise FaceEmbeddingKeyError(
                    "active face embedding key version is missing from "
                    "FACE_EMBEDDING_ENCRYPTION_KEYS"
                )
            raise FaceEmbeddingKeyVersionError(
                f"face embedding key version {target_version} is not configured"
            )
        setting_name = f"FACE_EMBEDDING_ENCRYPTION_KEYS[{target_version}]"
    else:
        if target_version != active_version:
            raise FaceEmbeddingKeyVersionError(
                f"face embedding key version {target_version} is not configured"
            )
        raw_value = getattr(cfg, "face_embedding_encryption_key", "") or ""
        setting_name = "FACE_EMBEDDING_ENCRYPTION_KEY"

    raw = (
        raw_value.get_secret_value() if isinstance(raw_value, SecretStr) else raw_value
    ).strip()
    if not raw:
        raise FaceEmbeddingKeyError(f"{setting_name} is not configured")

    try:
        key = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise FaceEmbeddingKeyError(f"{setting_name} is not valid base64") from exc

    if len(key) != KEY_BYTES:
        raise FaceEmbeddingKeyError(f"{setting_name} must decode to {KEY_BYTES} bytes")

    return key, target_version


def is_encrypted_embedding(blob: bytes | bytearray | memoryview | None) -> bool:
    """Whether a stored blob uses the encrypted envelope."""

    if blob is None:
        return False
    return bytes(blob).startswith(ENVELOPE_MAGIC)


def is_legacy_plaintext_embedding(
    blob: bytes | bytearray | memoryview | None,
) -> bool:
    """Whether a stored blob is a pre-encryption plaintext `FACEEMB1` row."""

    if blob is None:
        return False
    return bytes(blob).startswith(HEADER_MAGIC)


def face_embedding_key_version(stored: bytes) -> int:
    """Return the key version in a supported encrypted envelope header."""

    if not isinstance(stored, bytes) or not stored.startswith(ENVELOPE_MAGIC):
        raise FaceEmbeddingFormatError("stored embedding is not an encrypted envelope")
    if len(stored) < _ENVELOPE_HEADER.size + TAG_BYTES:
        raise FaceEmbeddingFormatError("encrypted embedding envelope is truncated")

    _magic, envelope_version, key_version, _nonce = _ENVELOPE_HEADER.unpack_from(stored)
    if envelope_version != ENVELOPE_VERSION:
        raise FaceEmbeddingFormatError(
            f"unsupported face embedding envelope version {envelope_version}"
        )
    if key_version == 0:
        raise FaceEmbeddingKeyVersionError(
            "face embedding key version must be positive"
        )
    return key_version


def _validate_plaintext(plaintext: bytes) -> None:
    """Require the exact `FACEEMB1` serialization, not just a magic prefix."""

    if not plaintext.startswith(HEADER_MAGIC):
        raise FaceEmbeddingFormatError("plaintext is not a FACEEMB1 embedding")
    if len(plaintext) < HEADER_STRUCT.size:
        raise FaceEmbeddingFormatError("plaintext face embedding is truncated")
    _magic, _version, algo_len, dim = HEADER_STRUCT.unpack_from(plaintext)
    expected = HEADER_STRUCT.size + algo_len + dim * 4
    if len(plaintext) != expected:
        raise FaceEmbeddingFormatError("plaintext face embedding length is invalid")
    try:
        embedding, _algo, _ver = deserialize_embedding(plaintext)
    except FaceEmbeddingError as exc:
        raise FaceEmbeddingFormatError("plaintext face embedding is malformed") from exc
    if embedding.size != dim:
        raise FaceEmbeddingFormatError("plaintext face embedding is malformed")


def _aad(header: bytes, student_id: int) -> bytes:
    if (
        isinstance(student_id, bool)
        or not isinstance(student_id, int)
        or not 0 <= student_id < 1 << 64
    ):
        raise FaceEmbeddingFormatError("invalid student id for embedding envelope")
    return header + _STUDENT_ID.pack(student_id)


def encrypt_face_embedding(
    plaintext: bytes,
    *,
    student_id: int,
    settings: Settings | None = None,
) -> bytes:
    """Wrap a plaintext `FACEEMB1` blob in a fresh AES-256-GCM envelope."""

    if not isinstance(plaintext, bytes):
        raise FaceEmbeddingFormatError("plaintext is not a FACEEMB1 embedding")
    _validate_plaintext(plaintext)

    key, key_version = load_face_embedding_key(settings)
    nonce = os.urandom(NONCE_BYTES)
    header = _ENVELOPE_HEADER.pack(ENVELOPE_MAGIC, ENVELOPE_VERSION, key_version, nonce)
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, _aad(header, student_id))
    return header + ciphertext


def decrypt_face_embedding(
    stored: bytes,
    *,
    student_id: int,
    settings: Settings | None = None,
) -> bytes:
    """Return the plaintext `FACEEMB1` blob for an encrypted or legacy row.

    A configured key is required even for a legacy plaintext row: a deployment
    missing its key must fail closed rather than continue using plaintext.
    Unknown formats and authentication failures raise without modifying data.
    """

    if not isinstance(stored, bytes):
        raise FaceEmbeddingFormatError("stored embedding is not bytes")

    if stored.startswith(ENVELOPE_MAGIC):
        key_version = face_embedding_key_version(stored)
        key, _ = load_face_embedding_key(settings, version=key_version)
        _magic, _version, _key_version, nonce = _ENVELOPE_HEADER.unpack_from(stored)
        header = stored[: _ENVELOPE_HEADER.size]
        try:
            plaintext = AESGCM(key).decrypt(
                nonce,
                stored[_ENVELOPE_HEADER.size :],
                _aad(header, student_id),
            )
        except InvalidTag as exc:
            raise FaceEmbeddingDecryptError(
                "face embedding failed authentication"
            ) from exc
        if not plaintext.startswith(HEADER_MAGIC):
            raise FaceEmbeddingFormatError(
                "decrypted payload is not a FACEEMB1 embedding"
            )
        _validate_plaintext(plaintext)
        return plaintext

    # Pre-encryption rows are accepted only in the exact shipped plaintext
    # format; arbitrary bytes must not be mistaken for a legacy embedding. Keep
    # requiring an active key for these rows, matching the original rollout
    # contract and ensuring a production deployment has encryption configured.
    if stored.startswith(HEADER_MAGIC):
        load_face_embedding_key(settings)
        _validate_plaintext(stored)
        return stored

    raise FaceEmbeddingFormatError("unsupported face embedding format")
