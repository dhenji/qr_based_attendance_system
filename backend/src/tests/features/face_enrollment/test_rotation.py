"""Batched face-embedding key rewrap safety and resumability tests."""

from __future__ import annotations

import base64

import numpy as np
import pytest
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings

from shared.face_embedding_crypto import (
    FaceEmbeddingCryptoError,
    FaceEmbeddingFormatError,
    FaceEmbeddingKeyVersionError,
    decrypt_face_embedding,
    encrypt_face_embedding,
    face_embedding_key_version,
)
from shared.face_embeddings import serialize_embedding

from features.face_enrollment.rotation import (
    FaceEmbeddingRotationError,
    inspect_face_embedding_key_versions,
    rotate_face_embedding_keys,
)
from features.student.model import Student
from tests.conftest import TEST_JWT_SECRET, Factories

OLD_KEY = bytes(range(32))
NEW_KEY = bytes(range(1, 33))
MISSING_KEY = bytes(range(2, 34))
OLD_KEY_B64 = base64.b64encode(OLD_KEY).decode("ascii")
NEW_KEY_B64 = base64.b64encode(NEW_KEY).decode("ascii")
MISSING_KEY_B64 = base64.b64encode(MISSING_KEY).decode("ascii")
PLAINTEXT = serialize_embedding(
    np.ones(128, dtype=np.float32) * 0.1, algorithm="mobilefacenet-v1"
)


def _settings(active_version: int, keys: dict[int, str]) -> Settings:
    return Settings(
        debug=True,
        jwt_secret=TEST_JWT_SECRET,
        face_embedding_encryption_key="",
        face_embedding_encryption_key_version=active_version,
        face_embedding_encryption_keys=keys,
    )


async def _student(factories: Factories, **overrides: object) -> Student:
    program = await factories.program()
    year_level = await factories.year_level(program)
    return await factories.student(year_level, **overrides)


async def _reload(session: AsyncSession, student: Student) -> Student:
    identity = inspect(student).identity
    assert identity is not None
    row = await session.get(Student, identity[0], populate_existing=True)
    assert row is not None
    return row


async def test_inspect_reports_plaintext_and_key_versions_without_modifying_rows(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    plaintext = await _student(factories, face_embedding=PLAINTEXT)
    old_encrypted = await _student(factories, face_embedding=None)
    old_blob = encrypt_face_embedding(
        PLAINTEXT, student_id=old_encrypted.id, settings=_settings(1, {1: OLD_KEY_B64})
    )
    old_encrypted.face_embedding = old_blob
    active_encrypted = await _student(factories, face_embedding=None)
    active_blob = encrypt_face_embedding(
        PLAINTEXT,
        student_id=active_encrypted.id,
        settings=_settings(2, {2: NEW_KEY_B64}),
    )
    active_encrypted.face_embedding = active_blob
    await test_db_session.commit()

    report = await inspect_face_embedding_key_versions(
        test_db_session,
        settings=_settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64}),
        batch_size=1,
    )

    assert report.active_key_version == 2
    assert report.key_versions == {1: 1, 2: 1}
    assert report.plaintext_remaining == 1
    assert report.has_non_active_rows
    assert (await _reload(test_db_session, plaintext)).face_embedding == PLAINTEXT
    assert (await _reload(test_db_session, old_encrypted)).face_embedding == old_blob
    assert (
        await _reload(test_db_session, active_encrypted)
    ).face_embedding == active_blob


async def test_rotation_rewraps_old_versions_and_is_idempotent(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    old_row = await _student(factories, face_embedding=None, face_embedding_version=4)
    old_row.face_embedding = encrypt_face_embedding(
        PLAINTEXT,
        student_id=old_row.id,
        settings=_settings(1, {1: OLD_KEY_B64}),
    )
    active_row = await _student(
        factories, face_embedding=None, face_embedding_version=9
    )
    active_row.face_embedding = encrypt_face_embedding(
        PLAINTEXT,
        student_id=active_row.id,
        settings=_settings(2, {2: NEW_KEY_B64}),
    )
    old_blob = old_row.face_embedding
    active_blob = active_row.face_embedding
    await test_db_session.commit()

    settings = _settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64})
    report = await rotate_face_embedding_keys(
        test_db_session, settings=settings, batch_size=1
    )

    assert report.batches == 2
    assert report.scanned == 2
    assert report.rewrapped == 1
    assert report.already_active == 1
    assert report.key_versions_remaining == {2: 2}
    assert report.plaintext_remaining == 0
    assert report.complete

    rotated = await _reload(test_db_session, old_row)
    assert rotated.face_embedding is not None
    assert rotated.face_embedding != old_blob
    # Header: 8-byte magic, 1-byte envelope version, 4-byte key version,
    # 12-byte nonce. A new nonce proves rewrap generated a fresh envelope.
    assert rotated.face_embedding[13:25] != old_blob[13:25]
    assert face_embedding_key_version(rotated.face_embedding) == 2
    assert (
        decrypt_face_embedding(
            rotated.face_embedding, student_id=old_row.id, settings=settings
        )
        == PLAINTEXT
    )
    assert rotated.face_embedding_version == 4

    unchanged = await _reload(test_db_session, active_row)
    assert unchanged.face_embedding == active_blob
    assert unchanged.face_embedding_version == 9

    rerun = await rotate_face_embedding_keys(
        test_db_session, settings=settings, batch_size=1
    )
    assert rerun.rewrapped == 0
    assert rerun.already_active == 2
    assert rerun.complete
    assert (
        await _reload(test_db_session, old_row)
    ).face_embedding == rotated.face_embedding


async def test_rotation_resumes_after_a_missing_old_key_is_added(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    first = await _student(factories, face_embedding=None, face_embedding_version=2)
    first.face_embedding = encrypt_face_embedding(
        PLAINTEXT, student_id=first.id, settings=_settings(1, {1: OLD_KEY_B64})
    )
    second = await _student(factories, face_embedding=None, face_embedding_version=3)
    second.face_embedding = encrypt_face_embedding(
        PLAINTEXT,
        student_id=second.id,
        settings=_settings(3, {3: MISSING_KEY_B64}),
    )
    second_original_blob = second.face_embedding
    await test_db_session.commit()

    incomplete_keyring = _settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64})
    with pytest.raises(FaceEmbeddingKeyVersionError):
        await rotate_face_embedding_keys(
            test_db_session, settings=incomplete_keyring, batch_size=1
        )

    first_after_interruption = await _reload(test_db_session, first)
    second_after_interruption = await _reload(test_db_session, second)
    assert first_after_interruption.face_embedding is not None
    assert face_embedding_key_version(first_after_interruption.face_embedding) == 2
    assert first_after_interruption.face_embedding_version == 2
    assert second_after_interruption.face_embedding == second_original_blob

    complete_keyring = _settings(
        2,
        {1: OLD_KEY_B64, 2: NEW_KEY_B64, 3: MISSING_KEY_B64},
    )
    report = await rotate_face_embedding_keys(
        test_db_session, settings=complete_keyring, batch_size=1
    )
    assert report.rewrapped == 1
    assert report.already_active == 1
    assert report.complete
    assert (
        face_embedding_key_version(
            (await _reload(test_db_session, second)).face_embedding or b""
        )
        == 2
    )


async def test_rotation_refuses_legacy_plaintext_without_modifying_it(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    row = await _student(factories, face_embedding=PLAINTEXT)
    await test_db_session.commit()

    with pytest.raises(
        FaceEmbeddingFormatError, match="run the face embedding backfill"
    ):
        await rotate_face_embedding_keys(
            test_db_session,
            settings=_settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64}),
        )

    assert (await _reload(test_db_session, row)).face_embedding == PLAINTEXT


async def test_rotation_validates_whole_batch_before_updating_rows(
    test_db_session: AsyncSession,
    factories: Factories,
) -> None:
    valid = await _student(factories, face_embedding=None)
    valid.face_embedding = encrypt_face_embedding(
        PLAINTEXT, student_id=valid.id, settings=_settings(1, {1: OLD_KEY_B64})
    )
    tampered = await _student(factories, face_embedding=None)
    tampered.face_embedding = encrypt_face_embedding(
        PLAINTEXT, student_id=tampered.id, settings=_settings(1, {1: OLD_KEY_B64})
    )
    tampered_blob = bytearray(tampered.face_embedding)
    tampered_blob[-1] ^= 0x01
    tampered.face_embedding = bytes(tampered_blob)
    valid_blob = valid.face_embedding
    tampered_original = tampered.face_embedding
    await test_db_session.commit()

    with pytest.raises(FaceEmbeddingCryptoError):
        await rotate_face_embedding_keys(
            test_db_session,
            settings=_settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64}),
        )

    assert (await _reload(test_db_session, valid)).face_embedding == valid_blob
    assert (
        await _reload(test_db_session, tampered)
    ).face_embedding == tampered_original


async def test_rotation_compare_and_swap_preserves_concurrent_enrollment(
    test_db_session: AsyncSession,
    factories: Factories,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import features.face_enrollment.rotation as rotation

    row = await _student(factories, face_embedding=None, face_embedding_version=2)
    row.face_embedding = encrypt_face_embedding(
        PLAINTEXT, student_id=row.id, settings=_settings(1, {1: OLD_KEY_B64})
    )
    concurrently_changed = await _student(
        factories, face_embedding=None, face_embedding_version=2
    )
    concurrently_changed.face_embedding = encrypt_face_embedding(
        PLAINTEXT,
        student_id=concurrently_changed.id,
        settings=_settings(1, {1: OLD_KEY_B64}),
    )
    await test_db_session.commit()

    first_blob = row.face_embedding
    original_loader = rotation._embedding_rows
    injected = False
    concurrent_blob = encrypt_face_embedding(
        PLAINTEXT,
        student_id=concurrently_changed.id,
        settings=_settings(2, {2: NEW_KEY_B64}),
    )

    async def load_then_simulate_new_enrollment(
        session: AsyncSession,
        *,
        last_id: int,
        batch_size: int,
    ) -> list[tuple[int, bytes]]:
        nonlocal injected
        rows = await original_loader(session, last_id=last_id, batch_size=batch_size)
        if rows and not injected:
            injected = True
            concurrent = await session.get(
                Student, concurrently_changed.id, populate_existing=True
            )
            assert concurrent is not None
            concurrent.face_embedding = concurrent_blob
            concurrent.face_embedding_version = 3
            await session.commit()
        return rows

    monkeypatch.setattr(rotation, "_embedding_rows", load_then_simulate_new_enrollment)

    with pytest.raises(FaceEmbeddingRotationError, match="changed while key rotation"):
        await rotate_face_embedding_keys(
            test_db_session,
            settings=_settings(2, {1: OLD_KEY_B64, 2: NEW_KEY_B64}),
        )

    first_after_race = await _reload(test_db_session, row)
    assert first_after_race.face_embedding == first_blob
    assert first_after_race.face_embedding_version == 2
    concurrent_after_race = await _reload(test_db_session, concurrently_changed)
    assert concurrent_after_race.face_embedding == concurrent_blob
    assert concurrent_after_race.face_embedding_version == 3
