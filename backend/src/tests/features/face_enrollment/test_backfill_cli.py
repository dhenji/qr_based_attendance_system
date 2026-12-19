"""CLI-level cover for the face-embedding backfill command (D28/T9)."""

from __future__ import annotations

import asyncio
import base64
from pathlib import Path

import numpy as np
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.config import Settings
from core.database import Base

from shared.face_embedding_crypto import ENVELOPE_MAGIC, face_embedding_key_version
from shared.face_embeddings import serialize_embedding

import tests.conftest  # noqa: F401  (registers SQLite shims before metadata DDL)
from features.face_enrollment.backfill_cli import main as backfill_main
from features.face_enrollment.rotation_cli import main as rotation_main
from features.program.model import Program, YearLevel
from features.student.model import Student
from tests.conftest import TEST_FACE_EMBEDDING_ENCRYPTION_KEY, TEST_JWT_SECRET

_PLAINTEXT = serialize_embedding(
    np.ones(128, dtype=np.float32) * 0.1, algorithm="mobilefacenet-v1"
)


def _settings(
    url: str,
    *,
    key: str = TEST_FACE_EMBEDDING_ENCRYPTION_KEY,
    version: int = 1,
    keyring: dict[int, str] | None = None,
) -> Settings:
    return Settings(
        debug=True,
        jwt_secret=TEST_JWT_SECRET,
        database_url=url,
        face_embedding_encryption_key=key,
        face_embedding_encryption_key_version=version,
        face_embedding_encryption_keys=keyring or {},
    )


async def _seed_file_db(url: str) -> list[int]:
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            program = Program(
                code="BSCS",
                name="Computer Science",
                total_years=4,
            )
            session.add(program)
            await session.flush()
            year = YearLevel(
                program_id=program.id,
                year_number=1,
                label="Year 1",
                term_structure={"terms": [{"code": "1ST", "weeks": 16}]},
                sort_order=1,
            )
            session.add(year)
            await session.flush()
            ids: list[int] = []
            for index in (1, 2):
                student = Student(
                    student_id=f"S{index:03d}",
                    email=f"s{index}@test.local",
                    first_name="Test",
                    last_name=f"Student {index}",
                    year_level_id=year.id,
                    face_embedding=_PLAINTEXT,
                    face_embedding_version=index,
                )
                session.add(student)
                await session.flush()
                ids.append(student.id)
            await session.commit()
            return ids
    finally:
        await engine.dispose()


async def _stored_rows(url: str) -> list[tuple[int, bytes | None, int]]:
    engine = create_async_engine(url)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            rows = (
                await session.execute(
                    select(
                        Student.id,
                        Student.face_embedding,
                        Student.face_embedding_version,
                    ).order_by(Student.id)
                )
            ).all()
            return [(row[0], row[1], row[2]) for row in rows]
    finally:
        await engine.dispose()


def test_cli_verify_backfill_and_idempotent_rerun(
    tmp_path: Path,
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'face-backfill.db'}"
    ids = asyncio.run(_seed_file_db(url))
    cfg = _settings(url)

    assert backfill_main(["--verify-only"], settings=cfg) == 1

    assert backfill_main([], settings=cfg) == 0

    rows = asyncio.run(_stored_rows(url))
    assert [row[0] for row in rows] == ids
    for student_id, blob, version in rows:
        assert blob is not None
        assert blob.startswith(ENVELOPE_MAGIC)
        assert not blob.startswith(b"FACEEMB1")
    assert [row[2] for row in rows] == [1, 2]

    assert backfill_main(["--verify-only"], settings=cfg) == 0
    first_blobs = [row[1] for row in rows]

    assert backfill_main([], settings=cfg) == 0
    second_rows = asyncio.run(_stored_rows(url))
    assert [row[1] for row in second_rows] == first_blobs
    assert [row[2] for row in second_rows] == [1, 2]


def test_cli_missing_key_fails_without_modifying_rows(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'face-backfill-nokey.db'}"
    asyncio.run(_seed_file_db(url))
    cfg = _settings(url, key="")

    assert backfill_main([], settings=cfg) == 1
    captured = capsys.readouterr()
    assert "FACE_EMBEDDING_ENCRYPTION_KEY" in captured.err

    rows = asyncio.run(_stored_rows(url))
    assert [row[1] for row in rows] == [_PLAINTEXT, _PLAINTEXT]


def test_rotation_cli_rewraps_and_verifies_active_key_version(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'face-key-rotation.db'}"
    asyncio.run(_seed_file_db(url))
    old_cfg = _settings(url)
    new_key = base64.b64encode(bytes(range(1, 33))).decode("ascii")
    new_cfg = _settings(
        url,
        key=TEST_FACE_EMBEDDING_ENCRYPTION_KEY,
        version=2,
        keyring={1: TEST_FACE_EMBEDDING_ENCRYPTION_KEY, 2: new_key},
    )

    assert backfill_main([], settings=old_cfg) == 0
    assert rotation_main(["--verify-only"], settings=new_cfg) == 1
    assert "key_versions=1:2" in capsys.readouterr().out

    assert rotation_main(["--batch-size", "1"], settings=new_cfg) == 0
    output = capsys.readouterr().out
    assert "rewrapped=2" in output
    assert "key_versions_remaining=2:2" in output
    assert rotation_main(["--verify-only"], settings=new_cfg) == 0
    verify_output = capsys.readouterr().out
    assert "key_versions=2:2" in verify_output
    assert "plaintext_remaining=0" in verify_output

    rows = asyncio.run(_stored_rows(url))
    assert [face_embedding_key_version(row[1] or b"") for row in rows] == [2, 2]
    # Key rotation is a storage rewrap, not an enrollment/model version change.
    assert [row[2] for row in rows] == [1, 2]


def test_rotation_cli_reports_plaintext_and_refuses_to_rotate_it(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'face-key-rotation-plaintext.db'}"
    asyncio.run(_seed_file_db(url))
    cfg = _settings(url)

    assert rotation_main(["--verify-only"], settings=cfg) == 1
    assert "plaintext_remaining=2" in capsys.readouterr().out

    assert rotation_main([], settings=cfg) == 1
    captured = capsys.readouterr()
    assert "legacy plaintext embeddings remain" in captured.err
    rows = asyncio.run(_stored_rows(url))
    assert [row[1] for row in rows] == [_PLAINTEXT, _PLAINTEXT]


def test_cli_rejects_non_positive_batch_size(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'face-backfill-batch.db'}"
    asyncio.run(_seed_file_db(url))

    cfg = _settings(url)
    assert backfill_main(["--batch-size", "0"], settings=cfg) == 1
    captured = capsys.readouterr()
    assert "--batch-size must be positive" in captured.err

    assert rotation_main(["--batch-size", "0"], settings=cfg) == 1
    captured = capsys.readouterr()
    assert "--batch-size must be positive" in captured.err
