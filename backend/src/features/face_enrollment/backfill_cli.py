"""Encrypt legacy plaintext face embeddings from the command line.

Run from ``backend/`` (the module lives under ``src``)::

    PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli
    PYTHONPATH=src .venv/bin/python -m features.face_enrollment.backfill_cli --verify-only

The key comes from the same configuration as the API: either the legacy
``FACE_EMBEDDING_ENCRYPTION_KEY`` setting or the active version in
``FACE_EMBEDDING_ENCRYPTION_KEYS``. ``--verify-only`` checks that zero legacy
plaintext rows remain and exits non-zero when any are left. A normal run
encrypts plaintext rows in batches, skips and validates already-encrypted rows,
then performs the same verification pass.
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

from features.face_enrollment.backfill import (
    DEFAULT_BATCH_SIZE,
    backfill_face_embeddings,
    count_plaintext_face_embeddings,
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m features.face_enrollment.backfill_cli",
        description="Encrypt legacy plaintext face embeddings at rest.",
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
        help="only report/verify that zero plaintext rows remain",
    )
    return parser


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
                remaining = await count_plaintext_face_embeddings(
                    session, batch_size=batch_size
                )
                print(f"plaintext_remaining={remaining}")
                if remaining:
                    print(
                        f"error: {remaining} plaintext face embedding(s) remain",
                        file=sys.stderr,
                    )
                    return 1
                return 0

            report = await backfill_face_embeddings(
                session, settings=cfg, batch_size=batch_size
            )
            print(
                "batches={} scanned={} encrypted={} already_encrypted={} "
                "plaintext_remaining={}".format(
                    report.batches,
                    report.scanned,
                    report.encrypted,
                    report.already_encrypted,
                    report.plaintext_remaining,
                )
            )
            if report.plaintext_remaining:
                print(
                    "error: {} plaintext face embedding(s) remain".format(
                        report.plaintext_remaining
                    ),
                    file=sys.stderr,
                )
                return 1
            return 0
    finally:
        await engine.dispose()


def main(
    argv: list[str] | None = None,
    *,
    settings: Settings | None = None,
) -> int:
    args = build_parser().parse_args(argv)
    if args.batch_size <= 0:
        print("error: --batch-size must be positive", file=sys.stderr)
        return 1

    try:
        cfg = settings or get_settings()
    except ValidationError as exc:
        print(f"error: invalid configuration: {exc}", file=sys.stderr)
        return 1

    try:
        if not args.verify_only:
            load_face_embedding_key(cfg)
        return asyncio.run(
            _run(
                cfg,
                batch_size=args.batch_size,
                verify_only=args.verify_only,
            )
        )
    except (FaceEmbeddingCryptoError, SQLAlchemyError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
