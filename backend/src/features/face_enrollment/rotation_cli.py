"""Rewrap face embeddings under the configured active encryption key.

Run from ``backend/`` with all still-needed key versions configured in
``FACE_EMBEDDING_ENCRYPTION_KEYS`` and the destination version selected by
``FACE_EMBEDDING_ENCRYPTION_KEY_VERSION``::

    PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli
    PYTHONPATH=src .venv/bin/python -m features.face_enrollment.rotation_cli --verify-only

Legacy plaintext rows must first be converted with ``backfill_cli``. The
rotation command is idempotent and commits bounded batches so it can resume
after interruption. Keep old keys configured until verification reports no
rows using them and backup-restore requirements are accounted for.
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from core.config import Settings, get_settings

from shared.face_embedding_crypto import (
    FaceEmbeddingCryptoError,
    load_face_embedding_key,
)

from features.face_enrollment.rotation import (
    DEFAULT_BATCH_SIZE,
    FaceEmbeddingKeyVersionReport,
    FaceEmbeddingRotationError,
    FaceEmbeddingRotationReport,
    inspect_face_embedding_key_versions,
    rotate_face_embedding_keys,
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m features.face_enrollment.rotation_cli",
        description="Rewrap encrypted face embeddings under the active key version.",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"rows per batch (default: {DEFAULT_BATCH_SIZE})",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="authenticate rows and report counts by key version without changing data",
    )
    return parser


def _version_summary(report: FaceEmbeddingKeyVersionReport) -> str:
    counts = ",".join(
        f"{version}:{count}" for version, count in sorted(report.key_versions.items())
    )
    return (
        f"active_key_version={report.active_key_version} "
        f"key_versions={counts or 'none'} "
        f"plaintext_remaining={report.plaintext_remaining}"
    )


def _rotation_summary(report: FaceEmbeddingRotationReport) -> str:
    versions = ",".join(
        f"{version}:{count}"
        for version, count in sorted(report.key_versions_remaining.items())
    )
    return (
        f"active_key_version={report.active_key_version} "
        f"batches={report.batches} scanned={report.scanned} "
        f"rewrapped={report.rewrapped} already_active={report.already_active} "
        f"key_versions_remaining={versions or 'none'} "
        f"plaintext_remaining={report.plaintext_remaining}"
    )


async def _run(
    cfg: Settings,
    *,
    batch_size: int,
    verify_only: bool,
) -> int:
    engine = create_async_engine(cfg.database_url)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            if verify_only:
                report = await inspect_face_embedding_key_versions(
                    session, settings=cfg, batch_size=batch_size
                )
                print(_version_summary(report))
                return 1 if report.has_non_active_rows else 0

            report = await rotate_face_embedding_keys(
                session, settings=cfg, batch_size=batch_size
            )
            print(_rotation_summary(report))
            return 0 if report.complete else 1
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None, *, settings: Settings | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.batch_size <= 0:
        print("error: --batch-size must be positive", file=sys.stderr)
        return 1

    try:
        cfg = settings or get_settings()
        load_face_embedding_key(cfg)
        return asyncio.run(
            _run(
                cfg,
                batch_size=args.batch_size,
                verify_only=args.verify_only,
            )
        )
    except ValidationError as exc:
        print(f"error: invalid configuration: {exc}", file=sys.stderr)
        return 1
    except (
        FaceEmbeddingCryptoError,
        FaceEmbeddingRotationError,
        SQLAlchemyError,
    ) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
