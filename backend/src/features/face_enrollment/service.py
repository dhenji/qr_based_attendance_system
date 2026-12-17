"""Biometric enrollment: quality gates, embedding generation, and revoke.

Enrollment runs the shared quality gates from `shared/face_quality.py` before
`shared/face_embedding_generator.py` produces a 512-d MobileFaceNet embedding.
The serialized `FACEEMB1` blob is encrypted with AES-256-GCM before it reaches
`students.face_embedding`; a missing or unusable key fails closed with 503
`face_embedding_unavailable`. A gate failure names the photo and the gate
(`front photo: No face detected`) so the UI can point at the failing input; the
upload's content-type is not trusted. Revoke clears the stored embedding and
invalidates the cache, so a stale vector cannot be used by a later match.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from core.config import Settings, get_settings

from shared.audit import record_audit
from shared.cache import invalidate_face_embedding
from shared.enums import AuditAction, AuditEntity
from shared.face_embedding_crypto import (
    FaceEmbeddingCryptoError,
    encrypt_face_embedding,
)
from shared.face_embedding_generator import (
    FaceEmbeddingGenerationError,
    generate_embedding_from_images,
)
from shared.face_quality import assess_image_bytes

from features.face_enrollment.exceptions import (
    InvalidImageException,
    MultipleFacesException,
    NoFaceDetectedException,
    QualityTooLowException,
)
from features.face_enrollment.schema import FaceEnrollmentResponse, FaceEnrollmentStatus
from features.student.exceptions import (
    FaceEmbeddingUnavailableException,
    StudentNotFoundException,
)
from features.student.model import Student

logger = logging.getLogger(__name__)


def _validate_photo(
    *,
    name: str,
    content: bytes,
    content_type: str | None,
    max_bytes: int,
) -> None:
    if not content:
        raise InvalidImageException(f"{name} photo is empty")

    if len(content) > max_bytes:
        raise InvalidImageException(
            f"{name} photo exceeds {max_bytes} bytes ({len(content)} received)"
        )

    # Content type is client-provided metadata and is not trusted. The actual
    # image format is verified by decoding the bytes in assess_image_bytes below;
    # a missing/mismatched content type is only rejected when decoding fails.


class FaceEnrollmentService:
    def __init__(self, session: AsyncSession, settings: Settings | None = None) -> None:
        self._session = session
        self._settings = settings or get_settings()

    async def get_face_enrollment_status(
        self, *, student_id: int
    ) -> FaceEnrollmentStatus:
        """Return whether the student currently has face data stored.

        An archived identity has its blob cleared, so a NULL blob always reads
        as "not enrolled" rather than relying on a separate flag.
        """

        student: Student | None = await self._session.get(Student, student_id)

        if student is None:
            raise StudentNotFoundException(student_id)

        if student.face_embedding is None:
            return FaceEnrollmentStatus(enrolled=False)

        return FaceEnrollmentStatus(
            enrolled=True,
            face_enrolled_at=student.face_enrolled_at,
            face_embedding_version=student.face_embedding_version or 0,
        )

    async def enroll_face(
        self,
        *,
        student_id: int,
        front: bytes,
        left: bytes,
        right: bytes,
        front_content_type: str | None = None,
        left_content_type: str | None = None,
        right_content_type: str | None = None,
        actor_id: int | None = None,
    ) -> FaceEnrollmentResponse:
        """Store a new face enrollment, superseding any previous one."""
        student: Student | None = await self._session.get(Student, student_id)

        if student is None:
            raise StudentNotFoundException(student_id)

        for name, content, content_type in (
            ("front", front, front_content_type),
            ("left", left, left_content_type),
            ("right", right, right_content_type),
        ):
            _validate_photo(
                name=name,
                content=content,
                content_type=content_type,
                max_bytes=self._settings.attachments_max_bytes,
            )

            result = await asyncio.to_thread(assess_image_bytes, content)
            if not result.ok:
                detail = f"{name} photo: {result.message or result.code}"
                code = result.code
                if code == "invalid_image":
                    raise InvalidImageException(detail)
                if code == "no_face_detected":
                    raise NoFaceDetectedException(detail)
                if code == "multiple_faces":
                    raise MultipleFacesException(detail)
                raise QualityTooLowException(detail)

        old_value: dict[str, Any] = self._face_snapshot(student)
        try:
            model = getattr(self._settings, "face_embedding_model", "mobilefacenet")
            preferred_algorithm = (
                "mobilefacenet-v1" if model == "mobilefacenet" else "mediapipe-v1"
            )
            embedding_blob, algorithm = await asyncio.to_thread(
                generate_embedding_from_images,
                front,
                left,
                right,
                algorithm=preferred_algorithm,
            )
        except FaceEmbeddingGenerationError as e:
            raise NoFaceDetectedException(str(e)) from e

        try:
            stored_blob = encrypt_face_embedding(
                embedding_blob,
                student_id=student.id,
                settings=self._settings,
            )
        except FaceEmbeddingCryptoError as exc:
            logger.exception(
                "Failed to encrypt face embedding for student %s", student.id
            )
            raise FaceEmbeddingUnavailableException() from exc

        student.face_embedding = stored_blob
        student.face_embedding_algorithm = algorithm
        student.face_enrolled_at = datetime.now(timezone.utc)
        student.face_embedding_version = (student.face_embedding_version or 0) + 1
        await self._session.flush()

        invalidate_face_embedding(student.id)

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.UPDATE,
            entity_type=AuditEntity.FACE_ENROLLMENT,
            entity_id=student.id,
            old_value=old_value,
            new_value=self._face_snapshot(student),
        )

        assert student.face_enrolled_at is not None

        return FaceEnrollmentResponse(
            student_id=student.id,
            face_enrolled_at=student.face_enrolled_at,
            face_embedding_version=student.face_embedding_version or 0,
        )

    async def revoke_face_enrollment(
        self, *, student_id: int, actor_id: int | None = None
    ) -> None:
        """Clear face data without deactivating the student record.

        The version is bumped rather than reset so devices holding a cached copy
        cannot keep matching against a stale embedding.
        """

        student: Student | None = await self._session.get(Student, student_id)

        if student is None:
            raise StudentNotFoundException(student_id)

        old_value: dict[str, Any] = self._face_snapshot(student)
        student.face_embedding = None
        student.face_embedding_algorithm = None
        student.face_enrolled_at = None
        student.face_embedding_version = (student.face_embedding_version or 0) + 1
        await self._session.flush()

        invalidate_face_embedding(student.id)

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.REVOKE,
            entity_type=AuditEntity.FACE_ENROLLMENT,
            entity_id=student.id,
            old_value=old_value,
            new_value=self._face_snapshot(student),
        )

    @staticmethod
    def _face_snapshot(student: Student) -> dict[str, Any]:
        """Face state without the embedding.

        The blob is deliberately never copied into an audit row. It is encrypted
        at rest (D28), but `audit_logs` is readable by every admin, so the
        `face_embedding_version` bump remains the only audit-visible change.
        See security-model.md *Client-Asserted Biometrics*.
        """
        return {
            "enrolled": student.face_embedding is not None,
            "face_enrolled_at": (
                student.face_enrolled_at.isoformat()
                if student.face_enrolled_at
                else None
            ),
            "face_embedding_version": student.face_embedding_version or 0,
        }
