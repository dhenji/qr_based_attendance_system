from __future__ import annotations

import struct
from pathlib import Path

import pytest

from features.system.backup_crypto import (
    FORMAT_VERSION,
    HEADER_BYTES,
    MAGIC,
    MAX_CHUNK_BYTES,
    MAX_PBKDF2_ITERATIONS,
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
)

KEY = "test-key-0123456789abcdef"
CHUNK_BYTES = 64
# Tests do not need production KDF strength; the header carries the value so
# decrypt reads whatever encrypt wrote.
ITERATIONS = 10


def _payload(size: int) -> bytes:
    return bytes((index * 7) % 256 for index in range(size))


def _header(blob: bytes) -> tuple[bytes, int, int, int, bytes, bytes, int]:
    return struct.unpack(">8sBII16s8sQ", blob[:HEADER_BYTES])


def _encrypt(
    tmp_path: Path,
    payload: bytes,
    *,
    key: str = KEY,
    chunk_size: int = CHUNK_BYTES,
) -> Path:
    source = tmp_path / "plain.bin"
    source.write_bytes(payload)
    container = tmp_path / "backup.sql.gz.enc"
    encrypt_file(
        source=source,
        destination=container,
        key=key,
        chunk_size=chunk_size,
        iterations=ITERATIONS,
    )
    return container


def _decrypt(
    tmp_path: Path, container: Path, *, key: str = KEY, name: str = "restored.bin"
) -> Path:
    destination = tmp_path / name
    decrypt_file(source=container, destination=destination, key=key)
    return destination


@pytest.mark.parametrize("size", [0, 1, 63, 64, 65, 128, 1000])
def test_encrypt_decrypt_round_trip(tmp_path: Path, size: int) -> None:
    payload = _payload(size)
    container = _encrypt(tmp_path, payload)

    assert _decrypt(tmp_path, container).read_bytes() == payload


def test_header_records_version_and_metadata(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, b"abc")
    magic, version, iterations, chunk_size, salt, prefix, length = _header(
        container.read_bytes()
    )

    assert magic == MAGIC
    assert HEADER_BYTES == 49
    assert version == FORMAT_VERSION
    assert iterations == ITERATIONS
    assert chunk_size == CHUNK_BYTES
    assert len(salt) == 16
    assert len(prefix) == 8
    assert length == 3


def test_each_container_uses_a_fresh_salt_and_nonce_prefix(tmp_path: Path) -> None:
    payload = b"same payload"
    first = _encrypt(tmp_path, payload).read_bytes()
    second = _encrypt(tmp_path, payload).read_bytes()

    first_header = _header(first)
    second_header = _header(second)

    assert first != second
    assert first_header[4] != second_header[4]  # salt
    assert first_header[5] != second_header[5]  # nonce prefix


def test_container_is_owner_only(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, b"abc")

    assert (container.stat().st_mode & 0o777) == 0o600


def test_container_does_not_reveal_plaintext(tmp_path: Path) -> None:
    payload = b"super-secret-dump-bytes"
    container = _encrypt(tmp_path, payload)

    assert payload not in container.read_bytes()


def test_wrong_key_fails_closed(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))

    with pytest.raises(BackupCryptoError, match="failed authentication"):
        _decrypt(tmp_path, container, key="not-the-key")

    assert not (tmp_path / "restored.bin").exists()
    assert not list(tmp_path.glob(".*.partial"))


def test_failed_decrypt_keeps_existing_destination(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))
    destination = tmp_path / "restored.bin"
    destination.write_bytes(b"previous contents")

    with pytest.raises(BackupCryptoError, match="failed authentication"):
        decrypt_file(source=container, destination=destination, key="not-the-key")

    assert destination.read_bytes() == b"previous contents"


def test_tampered_ciphertext_fails(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))
    blob = bytearray(container.read_bytes())
    blob[HEADER_BYTES] ^= 0x01
    container.write_bytes(blob)

    with pytest.raises(BackupCryptoError, match="failed authentication"):
        _decrypt(tmp_path, container)


def test_tampered_header_fails(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))
    blob = bytearray(container.read_bytes())
    blob[17] ^= 0x01  # first byte of the PBKDF2 salt
    container.write_bytes(blob)

    with pytest.raises(BackupCryptoError, match="failed authentication"):
        _decrypt(tmp_path, container)

    assert not (tmp_path / "restored.bin").exists()


def test_truncated_file_fails(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))
    container.write_bytes(container.read_bytes()[:-1])

    with pytest.raises(BackupCryptoError, match="truncated"):
        _decrypt(tmp_path, container)


def test_trailing_bytes_fail(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, _payload(200))
    container.write_bytes(container.read_bytes() + b"\x00")

    with pytest.raises(BackupCryptoError, match="trailing data"):
        _decrypt(tmp_path, container)


def test_reordered_chunks_fail(tmp_path: Path) -> None:
    chunk_bytes = CHUNK_BYTES + 16
    container = _encrypt(tmp_path, b"A" * CHUNK_BYTES + b"B" * CHUNK_BYTES)
    blob = container.read_bytes()
    first = blob[HEADER_BYTES : HEADER_BYTES + chunk_bytes]
    second = blob[HEADER_BYTES + chunk_bytes : HEADER_BYTES + 2 * chunk_bytes]
    container.write_bytes(blob[:HEADER_BYTES] + second + first)

    with pytest.raises(BackupCryptoError, match="failed authentication"):
        _decrypt(tmp_path, container)


def test_header_magic_mismatch_is_rejected(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, b"abc")
    blob = bytearray(container.read_bytes())
    blob[:8] = b"NOT-A-BK"
    container.write_bytes(blob)

    with pytest.raises(BackupCryptoError, match="not an Attendly backup"):
        _decrypt(tmp_path, container)


def test_unknown_format_version_is_rejected(tmp_path: Path) -> None:
    container = _encrypt(tmp_path, b"abc")
    blob = bytearray(container.read_bytes())
    blob[8] = 99
    container.write_bytes(blob)

    with pytest.raises(BackupCryptoError, match="unsupported backup format version 99"):
        _decrypt(tmp_path, container)


def test_missing_header_is_rejected(tmp_path: Path) -> None:
    container = tmp_path / "empty.enc"
    container.write_bytes(b"short")

    with pytest.raises(BackupCryptoError, match="missing header"):
        _decrypt(tmp_path, container)


def test_missing_key_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(BackupCryptoError, match="BACKUP_ENCRYPTION_KEY is not set"):
        _encrypt(tmp_path, b"abc", key="")

    container = _encrypt(tmp_path, b"abc")
    with pytest.raises(BackupCryptoError, match="BACKUP_ENCRYPTION_KEY is not set"):
        _decrypt(tmp_path, container, key="")


@pytest.mark.parametrize(
    "kwargs",
    [
        {"chunk_size": 0},
        {"chunk_size": MAX_CHUNK_BYTES + 1},
        {"iterations": 0},
        {"iterations": MAX_PBKDF2_ITERATIONS + 1},
    ],
)
def test_encrypt_rejects_out_of_range_parameters(
    tmp_path: Path, kwargs: dict[str, int]
) -> None:
    source = tmp_path / "plain.bin"
    source.write_bytes(b"abc")
    destination = tmp_path / "blob.enc"

    with pytest.raises(ValueError):
        encrypt_file(
            source=source,
            destination=destination,
            key=KEY,
            **kwargs,
        )
    assert not destination.exists()
