"""Resumable, batched rewrap of encrypted face embeddings to the active key."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings, get_settings

from shared.face_embedding_crypto import (
    FaceEmbeddingFormatError,
    decrypt_face_embedding,
    encrypt_face_embedding,
    face_embedding_key_version,
    is_legacy_plaintext_embedding,
    load_face_embedding_key,
)

from features.student.model import Student

DEFAULT_BATCH_SIZE = 100


class FaceEmbeddingRotationError(Exception):
    """The stored rows changed during the key-rotation operation."""


@dataclass(frozen=True, slots=True)
class FaceEmbeddingKeyVersionReport:
    active_key_version: int
    key_versions: dict[int, int]
    plaintext_remaining: int

    @property
    def has_non_active_rows(self) -> bool:
        return self.plaintext_remaining > 0 or any(
            version != self.active_key_version and count > 0
            for version, count in self.key_versions.items()
        )


@dataclass(frozen=True, slots=True)
class FaceEmbeddingRotationReport:
    active_key_version: int
    batches: int
    scanned: int
    rewrapped: int
    already_active: int
    key_versions_remaining: dict[int, int]
    plaintext_remaining: int

    @property
    def complete(self) -> bool:
        return self.plaintext_remaining == 0 and all(
            version == self.active_key_version or count == 0
            for version, count in self.key_versions_remaining.items()
        )


async def _embedding_rows(
    session: AsyncSession,
    *,
    last_id: int,
    batch_size: int,
) -> list[tuple[int, bytes]]:
    result = await session.execute(
        select(Student.id, Student.face_embedding)
        .where(
            Student.id > last_id,
            Student.face_embedding.is_not(None),
        )
        .order_by(Student.id.asc())
        .limit(batch_size)
    )
    return [(row[0], bytes(row[1])) for row in result.all()]


async def inspect_face_embedding_key_versions(
    session: AsyncSession,
    *,
    settings: Settings | None = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> FaceEmbeddingKeyVersionReport:
    """Authenticate stored rows and count them by envelope key version."""

    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    cfg = settings or get_settings()
    _, active_version = load_face_embedding_key(cfg)
    key_versions: dict[int, int] = {}
    plaintext_remaining = 0
    last_id = 0

    while True:
        rows = await _embedding_rows(session, last_id=last_id, batch_size=batch_size)
        if not rows:
            break

        for student_id, blob in rows:
            last_id = student_id
            if is_legacy_plaintext_embedding(blob):
                # Preserve the existing requirement that a usable active key
                # be configured even while legacy rows remain readable.
                decrypt_face_embedding(blob, student_id=student_id, settings=cfg)
                plaintext_remaining += 1
                continue

            version = face_embedding_key_version(blob)
            decrypt_face_embedding(blob, student_id=student_id, settings=cfg)
            key_versions[version] = key_versions.get(version, 0) + 1

    return FaceEmbeddingKeyVersionReport(
        active_key_version=active_version,
        key_versions=key_versions,
        plaintext_remaining=plaintext_remaining,
    )


async def rotate_face_embedding_keys(
    session: AsyncSession,
    *,
    settings: Settings | None = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> FaceEmbeddingRotationReport:
    """Rewrap old-version rows under the active key, preserving row versions.

    Each batch is fully decrypted and validated before any update. Updates use
    the old ciphertext as a compare-and-swap condition so a concurrent
    enrollment or revoke is never overwritten. Committed batches are safe to
    encounter again: active-version rows are authenticated and skipped.
    Legacy plaintext rows are deliberately left to the existing backfill CLI.
    """

    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    cfg = settings or get_settings()
    _, active_version = load_face_embedding_key(cfg)
    batches = 0
    scanned = 0
    rewrapped = 0
    already_active = 0
    last_id = 0

    while True:
        rows = await _embedding_rows(session, last_id=last_id, batch_size=batch_size)
        if not rows:
            break

        batches += 1
        pending_updates: list[tuple[int, bytes, bytes]] = []

        for student_id, blob in rows:
            last_id = student_id
            scanned += 1
            if is_legacy_plaintext_embedding(blob):
                raise FaceEmbeddingFormatError(
                    "legacy plaintext embeddings remain; run the face embedding "
                    "backfill before key rotation"
                )

            version = face_embedding_key_version(blob)
            plaintext = decrypt_face_embedding(
                blob, student_id=student_id, settings=cfg
            )
            if version == active_version:
                already_active += 1
                continue

            ciphertext = encrypt_face_embedding(
                plaintext, student_id=student_id, settings=cfg
            )
            pending_updates.append((student_id, blob, ciphertext))

        for student_id, old_blob, ciphertext in pending_updates:
            result = await session.execute(
                update(Student)
                .where(
                    Student.id == student_id,
                    Student.face_embedding == old_blob,
                )
                .values(face_embedding=ciphertext)
            )
            if result.rowcount != 1:
                await session.rollback()
                raise FaceEmbeddingRotationError(
                    f"student {student_id} changed while key rotation was running"
                )
            rewrapped += 1

        await session.commit()

    verification = await inspect_face_embedding_key_versions(
        session, settings=cfg, batch_size=batch_size
    )
    return FaceEmbeddingRotationReport(
        active_key_version=active_version,
        batches=batches,
        scanned=scanned,
        rewrapped=rewrapped,
        already_active=already_active,
        key_versions_remaining=verification.key_versions,
        plaintext_remaining=verification.plaintext_remaining,
    )
