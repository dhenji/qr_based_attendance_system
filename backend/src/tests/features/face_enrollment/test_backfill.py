"""Batched, idempotent backfill of legacy plaintext face embeddings.

Covers the rollout path described by D28/T9: legacy `FACEEMB1` rows are
encrypted in id-ordered batches, already-encrypted rows are validated and
skipped, `face_embedding_version` never moves, and bad rows fail closed without
modifying stored bytes.
"""

from __future__ import annotations

import base64
import struct
from types import SimpleNamespace

import numpy as np
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings

from shared.face_embedding_crypto import (
    ENVELOPE_MAGIC,
    FaceEmbeddingDecryptError,
    FaceEmbeddingFormatError,
    FaceEmbeddingKeyError,
    FaceEmbeddingKeyVersionError,
    decrypt_face_embedding,
    encrypt_face_embedding,
)
from shared.face_embeddings import serialize_embedding

from features.face_enrollment.backfill import (
    backfill_face_embeddings,
    count_plaintext_face_embeddings,
)
from features.student.model import Student
from tests.conftest import Factories

_PLAINTEXT_A = serialize_embedding(
    np.ones(128, dtype=np.float32) * 0.1, algorithm="mobilefacenet-v1"
)
_PLAINTEXT_B = serialize_embedding(
    np.ones(128, dtype=np.float32) * 0.2, algorithm="mobilefacenet-v1"
)


def _bad_settings(key: str = "", version: int = 1) -> SimpleNamespace:
    return SimpleNamespace(
        face_embedding_encryption_key=key,
        face_embedding_encryption_key_version=version,
    )


async def _student(factories: Factories, **overrides: object) -> Student:
    program = await factories.program()
    year_level = await factories.year_level(program)
    return await factories.student(year_level, **overrides)


async def _reload(session: AsyncSession, student: Student) -> Student:
    row = await session.scalar(
        select(Student)
        .where(Student.id == student.id)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


async def test_backfill_encrypts_legacy_rows_and_is_idempotent(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    plain = await _student(
        factories, face_embedding=_PLAINTEXT_A, face_embedding_version=4
    )
    plain_other = await _student(
        factories, face_embedding=_PLAINTEXT_B, face_embedding_version=0
    )
    null_row = await _student(factories, face_embedding=None)
    assert null_row.id > plain_other.id
    encrypted_row = await _student(factories, face_embedding=b"placeholder")
    encrypted_version = encrypt_face_embedding(
        _PLAINTEXT_A, student_id=encrypted_row.id, settings=settings
    )
    encrypted_row.face_embedding = encrypted_version
    encrypted_row.face_embedding_version = 7
    await test_db_session.commit()

    report = await backfill_face_embeddings(test_db_session, settings=settings)

    assert report.batches == 1
    assert report.scanned == 3
    assert report.encrypted == 2
    assert report.already_encrypted == 1
    assert report.plaintext_remaining == 0

    plain_row = await _reload(test_db_session, plain)
    assert plain_row.face_embedding is not None
    assert plain_row.face_embedding.startswith(ENVELOPE_MAGIC)
    assert (
        decrypt_face_embedding(
            plain_row.face_embedding, student_id=plain.id, settings=settings
        )
        == _PLAINTEXT_A
    )
    assert plain_row.face_embedding_version == 4
    first_ciphertext = plain_row.face_embedding

    other_row = await _reload(test_db_session, plain_other)
    assert other_row.face_embedding is not None
    assert (
        decrypt_face_embedding(
            other_row.face_embedding, student_id=plain_other.id, settings=settings
        )
        == _PLAINTEXT_B
    )
    assert other_row.face_embedding_version == 0

    encrypted_after = await _reload(test_db_session, encrypted_row)
    assert encrypted_after.face_embedding == encrypted_version
    assert encrypted_after.face_embedding_version == 7

    second = await backfill_face_embeddings(test_db_session, settings=settings)
    assert second.encrypted == 0
    assert second.already_encrypted == 3
    assert second.plaintext_remaining == 0

    plain_again = await _reload(test_db_session, plain)
    assert plain_again.face_embedding == first_ciphertext
    assert await count_plaintext_face_embeddings(test_db_session) == 0


async def test_backfill_processes_rows_in_small_batches(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    rows = [await _student(factories, face_embedding=_PLAINTEXT_A) for _ in range(3)]
    await test_db_session.commit()

    report = await backfill_face_embeddings(
        test_db_session, settings=settings, batch_size=1
    )

    assert report.batches == 3
    assert report.scanned == 3
    assert report.encrypted == 3
    assert report.plaintext_remaining == 0
    for row in rows:
        stored = await _reload(test_db_session, row)
        assert stored.face_embedding is not None
        assert stored.face_embedding.startswith(ENVELOPE_MAGIC)


async def test_backfill_without_key_fails_closed(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    row = await _student(factories, face_embedding=_PLAINTEXT_A)
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingKeyError):
        await backfill_face_embeddings(test_db_session, settings=_bad_settings())

    stored = await _reload(test_db_session, row)
    assert stored.face_embedding == _PLAINTEXT_A
    assert await count_plaintext_face_embeddings(test_db_session) == 1


async def test_backfill_aborts_batch_on_unknown_format_without_partial_write(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    good = await _student(factories, face_embedding=_PLAINTEXT_A)
    bad = await _student(factories, face_embedding=b"unsupported-format")
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingFormatError):
        await backfill_face_embeddings(test_db_session, settings=settings)

    good_after = await _reload(test_db_session, good)
    bad_after = await _reload(test_db_session, bad)
    # Validation happens before the batch UPDATE, so even the earlier valid
    # row is left untouched.
    assert good_after.face_embedding == _PLAINTEXT_A
    assert bad_after.face_embedding == b"unsupported-format"


async def test_backfill_wrong_key_fails_closed_without_modifying_data(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    row = await _student(factories, face_embedding=None)
    ciphertext = encrypt_face_embedding(
        _PLAINTEXT_A, student_id=row.id, settings=settings
    )
    row.face_embedding = ciphertext
    await test_db_session.commit()

    wrong_settings = Settings(
        debug=True,
        jwt_secret="test-secret-0123456789abcdef-0123456789",
        face_embedding_encryption_key=base64.b64encode(bytes(range(1, 33))).decode(
            "ascii"
        ),
        face_embedding_encryption_key_version=1,
    )
    with pytest.raises(FaceEmbeddingDecryptError):
        await backfill_face_embeddings(test_db_session, settings=wrong_settings)

    after = await _reload(test_db_session, row)
    assert after.face_embedding == ciphertext


async def test_backfill_rejects_swapped_ciphertext(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    first = await _student(factories, face_embedding=None)
    second = await _student(factories, face_embedding=None)
    ciphertext_for_first = encrypt_face_embedding(
        _PLAINTEXT_A, student_id=first.id, settings=settings
    )
    second.face_embedding = ciphertext_for_first
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingDecryptError):
        await backfill_face_embeddings(test_db_session, settings=settings)

    after = await _reload(test_db_session, second)
    assert after.face_embedding == ciphertext_for_first


async def test_backfill_rejects_unsupported_envelope_and_key_versions(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    row = await _student(factories, face_embedding=None)
    ciphertext = bytearray(
        encrypt_face_embedding(_PLAINTEXT_A, student_id=row.id, settings=settings)
    )
    # Header layout: 8-byte magic, 1-byte envelope version, 4-byte key version.
    ciphertext[8] = 2
    row.face_embedding = bytes(ciphertext)
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingFormatError):
        await backfill_face_embeddings(test_db_session, settings=settings)

    after = await _reload(test_db_session, row)
    assert after.face_embedding == bytes(ciphertext)

    # Restore envelope version and bump key version.
    key_version_blob = bytearray(ciphertext)
    key_version_blob[8] = 1
    key_version_blob[9:13] = struct.pack(">I", 2)
    after.face_embedding = bytes(key_version_blob)
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingKeyVersionError):
        await backfill_face_embeddings(test_db_session, settings=settings)

    stored = await _reload(test_db_session, after)
    assert stored.face_embedding == bytes(key_version_blob)
    assert await count_plaintext_face_embeddings(test_db_session) == 0


async def test_count_plaintext_only_counts_legacy_format(
    test_db_session: AsyncSession,
    factories: Factories,
    settings: Settings,
) -> None:
    plain = await _student(factories, face_embedding=_PLAINTEXT_A)
    encrypted = await _student(factories, face_embedding=None)
    encrypted.face_embedding = encrypt_face_embedding(
        _PLAINTEXT_A, student_id=encrypted.id, settings=settings
    )
    await _student(factories, face_embedding=None)
    await test_db_session.commit()

    assert await count_plaintext_face_embeddings(test_db_session) == 1
    stored = await test_db_session.scalar(
        select(Student.face_embedding).where(Student.id == plain.id)
    )
    assert stored == _PLAINTEXT_A
