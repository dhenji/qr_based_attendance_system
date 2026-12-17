"""Idempotent batched backfill for legacy plaintext face embeddings.

Before server-side encryption shipped, `students.face_embedding` held the
serialized `FACEEMB1` blob directly. The rollout path is:

1. deploy code that always encrypts new writes and reads both envelopes and
   legacy plaintext, then
2. run the CLI (`features.face_enrollment.backfill_cli`) with the production
   key to wrap every remaining plaintext row, then
3. verify the plaintext count is zero.

Backfill never changes `face_embedding_version`, so clients do not need to
re-pull. Already-encrypted rows are validated (authentication, key version, and
student-ID binding) but not rewritten; unknown formats, wrong keys, and tampered
ciphertext abort without modifying the offending row.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings, get_settings

from shared.face_embedding_crypto import (
    FaceEmbeddingFormatError,
    decrypt_face_embedding,
    encrypt_face_embedding,
    is_encrypted_embedding,
    is_legacy_plaintext_embedding,
    load_face_embedding_key,
)

from features.student.model import Student

DEFAULT_BATCH_SIZE = 100


@dataclass(frozen=True, slots=True)
class BackfillReport:
    """Counts from one backfill run (also carries the final verification)."""

    batches: int = 0
    scanned: int = 0
    encrypted: int = 0
    already_encrypted: int = 0
    plaintext_remaining: int = 0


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


async def count_plaintext_face_embeddings(
    session: AsyncSession,
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> int:
    """Count non-null rows still carrying legacy plaintext `FACEEMB1` bytes."""

    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    remaining = 0
    last_id = 0

    while True:
        rows = await _embedding_rows(session, last_id=last_id, batch_size=batch_size)
        if not rows:
            return remaining

        for student_id, blob in rows:
            last_id = student_id
            if is_legacy_plaintext_embedding(blob):
                remaining += 1


async def backfill_face_embeddings(
    session: AsyncSession,
    *,
    settings: Settings | None = None,
    batch_size: int = DEFAULT_BATCH_SIZE,
) -> BackfillReport:
    """Encrypt every legacy plaintext row in id-ordered batches.

    A missing/malformed key fails before any row is touched. Every batch is
    validated in memory first, then updated and committed together so an
    unknown/tampered/wrong-key row cannot partially mutate its batch. Existing
    encrypted rows are authenticated and skipped without changing their bytes
    or `face_embedding_version`.
    """

    if batch_size <= 0:
        raise ValueError("batch_size must be positive")

    cfg = settings or get_settings()
    load_face_embedding_key(cfg)

    batches = 0
    scanned = 0
    encrypted = 0
    already_encrypted = 0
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

            if is_encrypted_embedding(blob):
                # Validate key version, AAD binding, and authentication tag so
                # a wrong key or tampered row fails closed instead of being
                # mistaken for a clean "skip".
                decrypt_face_embedding(blob, student_id=student_id, settings=cfg)
                already_encrypted += 1
                continue

            if is_legacy_plaintext_embedding(blob):
                ciphertext = encrypt_face_embedding(
                    blob, student_id=student_id, settings=cfg
                )
                pending_updates.append((student_id, blob, ciphertext))
                continue

            raise FaceEmbeddingFormatError(
                f"student {student_id} has an unsupported face embedding format"
            )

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
                raise FaceEmbeddingFormatError(
                    f"student {student_id} changed while the backfill was running"
                )
            encrypted += 1

        await session.commit()

    plaintext_remaining = await count_plaintext_face_embeddings(
        session, batch_size=batch_size
    )
    return BackfillReport(
        batches=batches,
        scanned=scanned,
        encrypted=encrypted,
        already_encrypted=already_encrypted,
        plaintext_remaining=plaintext_remaining,
    )
