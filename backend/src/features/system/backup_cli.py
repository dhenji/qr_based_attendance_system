"""Encrypt or decrypt a backup container from the command line.

Run from ``backend/`` (the module lives under ``src``)::

    BACKUP_ENCRYPTION_KEY=… PYTHONPATH=src .venv/bin/python \
        -m features.system.backup_cli decrypt \
        --in ../backups/backup_20260825_020000.sql.gz.enc \
        --out /tmp/backup_20260825_020000.sql.gz

The key comes from ``BACKUP_ENCRYPTION_KEY`` unless ``--key`` is passed. An
``encrypt`` subcommand exists for key rotation: decrypt with the old key,
re-encrypt with the new one. Decryption authenticates every chunk, and both
paths write through an atomic replace, so a wrong key, a tampered file, or a
failure mid-write exits non-zero and leaves the destination untouched.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from features.system.backup_crypto import (
    BackupCryptoError,
    decrypt_file,
    encrypt_file,
)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m features.system.backup_cli",
        description="Encrypt or decrypt an Attendly backup container.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    for command, help_text in (
        ("encrypt", "wrap a gzip stream in the AES-256-GCM container"),
        ("decrypt", "authenticate and unwrap a backup container"),
    ):
        child = sub.add_parser(command, help=help_text)
        child.add_argument(
            "--in",
            dest="source",
            type=Path,
            required=True,
            help="source file (encrypted container for decrypt, plaintext for encrypt)",
        )
        child.add_argument(
            "--out",
            dest="destination",
            type=Path,
            required=True,
            help="output path, written owner-only through an atomic replace",
        )
        child.add_argument(
            "--key",
            help="passphrase; defaults to $BACKUP_ENCRYPTION_KEY (prefer the env var)",
        )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    key = args.key or os.environ.get("BACKUP_ENCRYPTION_KEY")
    if not key:
        print(
            "error: BACKUP_ENCRYPTION_KEY is not set (or pass --key)",
            file=sys.stderr,
        )
        return 1
    try:
        if args.command == "encrypt":
            encrypt_file(source=args.source, destination=args.destination, key=key)
        else:
            decrypt_file(source=args.source, destination=args.destination, key=key)
    except (BackupCryptoError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    action = "encrypted" if args.command == "encrypt" else "decrypted"
    print(f"{action} {args.source} -> {args.destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
