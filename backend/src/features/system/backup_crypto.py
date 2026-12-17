"""Authenticated encryption container for database backups.

``openssl enc`` does not implement AEAD modes, so the old
``openssl enc -aes-256-gcm`` pipeline stage could never run on OpenSSL 3.x.
This module replaces it with an in-process AES-256-GCM container built on
``cryptography``:

* a 49-byte header (magic, format version, KDF iterations, chunk size,
  PBKDF2 salt, nonce prefix, plaintext length);
* the plaintext split into independently authenticated chunks;
* a per-chunk nonce made from the file's random prefix plus the chunk index,
  and AAD binding both the header and that index.

Because the header is authenticated as AAD and the plaintext length is part
of it, truncation, appended data, reordered chunks and header edits all fail
closed. The same holds for a wrong ``BACKUP_ENCRYPTION_KEY``.

The module is deliberately free of settings/database imports so the restore
CLI (``features.system.backup_cli``) can run in a minimal environment.
"""

from __future__ import annotations

import os
import struct
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

MAGIC = b"ATTNBKUP"
FORMAT_VERSION = 1

SALT_BYTES = 16
NONCE_PREFIX_BYTES = 8
KEY_BYTES = 32
TAG_BYTES = 16

DEFAULT_CHUNK_BYTES = 1024 * 1024
MAX_CHUNK_BYTES = 64 * 1024 * 1024
DEFAULT_PBKDF2_ITERATIONS = 600_000
MAX_PBKDF2_ITERATIONS = 10_000_000

# > magic, version, KDF iterations, chunk size, salt, nonce prefix, plaintext
# length. The header is authenticated as each chunk's AAD, so no field can be
# edited without breaking decryption.
_HEADER = struct.Struct(">8sBII16s8sQ")
HEADER_BYTES: int = _HEADER.size


class BackupCryptoError(Exception):
    """The container is malformed, truncated, tampered with, or keyed wrong."""


def derive_key(passphrase: str, *, salt: bytes, iterations: int) -> bytes:
    """PBKDF2-HMAC-SHA256 derive the 256-bit data-encryption key."""
    return PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=KEY_BYTES,
        salt=salt,
        iterations=iterations,
    ).derive(passphrase.encode("utf-8"))


def encrypt_file(
    *,
    source: Path,
    destination: Path,
    key: str,
    chunk_size: int = DEFAULT_CHUNK_BYTES,
    iterations: int = DEFAULT_PBKDF2_ITERATIONS,
) -> None:
    """Encrypt ``source`` into ``destination`` with a versioned AEAD container.

    The plaintext is streamed one chunk at a time, so a multi-gigabyte dump is
    never buffered in memory. A failure leaves no partial ``destination``.
    """
    _require_key(key)
    if not 1 <= chunk_size <= MAX_CHUNK_BYTES:
        raise ValueError(f"chunk_size must be between 1 and {MAX_CHUNK_BYTES}")
    if not 1 <= iterations <= MAX_PBKDF2_ITERATIONS:
        raise ValueError(f"iterations must be between 1 and {MAX_PBKDF2_ITERATIONS}")

    salt = os.urandom(SALT_BYTES)
    nonce_prefix = os.urandom(NONCE_PREFIX_BYTES)
    index = 0
    written = 0
    with source.open("rb") as src, _atomic_output(destination) as out:
        # fstat on the open handle, not the path: the header length must
        # describe the bytes this read loop actually consumes.
        plaintext_length = os.fstat(src.fileno()).st_size
        header = _HEADER.pack(
            MAGIC,
            FORMAT_VERSION,
            iterations,
            chunk_size,
            salt,
            nonce_prefix,
            plaintext_length,
        )
        cipher = AESGCM(derive_key(key, salt=salt, iterations=iterations))

        out.write(header)
        while True:
            chunk = src.read(chunk_size)
            if not chunk:
                break
            out.write(
                cipher.encrypt(_nonce(nonce_prefix, index), chunk, _aad(header, index))
            )
            written += len(chunk)
            index += 1
        if written != plaintext_length:
            raise BackupCryptoError(
                "source file changed while it was being encrypted "
                f"(expected {plaintext_length} bytes, read {written})"
            )


def decrypt_file(*, source: Path, destination: Path, key: str) -> None:
    """Authenticate and decrypt a container produced by :func:`encrypt_file`.

    Every chunk is authenticated before its plaintext is written. A wrong key,
    tampered ciphertext, truncated file, or reordered chunks raise
    :class:`BackupCryptoError` and leave ``destination`` untouched.
    """
    _require_key(key)
    with source.open("rb") as src:
        # fstat on the open handle so the size check describes the bytes this
        # read loop actually sees.
        source_size = os.fstat(src.fileno()).st_size
        if source_size < HEADER_BYTES:
            raise BackupCryptoError("backup file is truncated (missing header)")

        header = src.read(HEADER_BYTES)
        if len(header) != HEADER_BYTES:
            raise BackupCryptoError("backup file is truncated (missing header)")
        (
            magic,
            version,
            iterations,
            chunk_size,
            salt,
            nonce_prefix,
            plaintext_length,
        ) = _HEADER.unpack(header)

        if magic != MAGIC:
            raise BackupCryptoError("not an Attendly backup container")
        if version != FORMAT_VERSION:
            raise BackupCryptoError(
                f"unsupported backup format version {version} "
                f"(this tool reads version {FORMAT_VERSION})"
            )
        if not 1 <= iterations <= MAX_PBKDF2_ITERATIONS:
            raise BackupCryptoError("corrupt backup header (invalid KDF iterations)")
        if not 1 <= chunk_size <= MAX_CHUNK_BYTES:
            raise BackupCryptoError("corrupt backup header (invalid chunk size)")

        chunk_count = (plaintext_length + chunk_size - 1) // chunk_size
        expected_size = HEADER_BYTES + plaintext_length + chunk_count * TAG_BYTES
        if source_size != expected_size:
            raise BackupCryptoError(
                "backup file is truncated or has trailing data "
                f"(expected {expected_size} bytes, found {source_size})"
            )

        cipher = AESGCM(derive_key(key, salt=salt, iterations=iterations))
        written = 0
        with _atomic_output(destination) as out:
            for index in range(chunk_count):
                remaining = plaintext_length - written
                length = min(chunk_size, remaining) + TAG_BYTES
                blob = src.read(length)
                if len(blob) != length:
                    raise BackupCryptoError("backup file is truncated")
                try:
                    chunk = cipher.decrypt(
                        _nonce(nonce_prefix, index), blob, _aad(header, index)
                    )
                except InvalidTag as exc:
                    raise BackupCryptoError(
                        "backup file failed authentication "
                        "(wrong BACKUP_ENCRYPTION_KEY or tampered data)"
                    ) from exc
                out.write(chunk)
                written += len(chunk)

            if written != plaintext_length:
                raise BackupCryptoError(
                    "backup file is truncated "
                    f"(expected {plaintext_length} bytes, read {written})"
                )


def _require_key(key: str) -> None:
    if not key:
        raise BackupCryptoError("BACKUP_ENCRYPTION_KEY is not set")


def _nonce(prefix: bytes, index: int) -> bytes:
    """96-bit GCM nonce: per-file random prefix plus the chunk index."""
    return prefix + index.to_bytes(4, "big")


def _aad(header: bytes, index: int) -> bytes:
    """Bind the authenticated header and the chunk's position to its tag."""
    return header + index.to_bytes(4, "big")


@contextmanager
def _atomic_output(destination: Path) -> Iterator[BinaryIO]:
    """Write through an owner-only temp file, then rename on success.

    A failed encrypt/decrypt must never leave a partial blob (or partial
    plaintext) behind, nor replace an existing destination.
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(
        prefix=f".{destination.name}.",
        suffix=".partial",
        dir=destination.parent,
    )
    temp_path = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            yield handle
        os.replace(temp_path, destination)
    except BaseException:
        temp_path.unlink(missing_ok=True)
        raise
