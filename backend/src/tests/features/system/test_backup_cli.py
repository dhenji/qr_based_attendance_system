from __future__ import annotations

from pathlib import Path

import pytest

from features.system.backup_cli import main


def test_cli_round_trip(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source = tmp_path / "backup.dump.gz"
    payload = b"compressed dump bytes" * 100
    source.write_bytes(payload)
    encrypted = tmp_path / "backup.sql.gz.enc"
    restored = tmp_path / "restored.dump.gz"
    monkeypatch.setenv("BACKUP_ENCRYPTION_KEY", "cli-key-0123456789")

    assert main(["encrypt", "--in", str(source), "--out", str(encrypted)]) == 0
    assert main(["decrypt", "--in", str(encrypted), "--out", str(restored)]) == 0

    assert restored.read_bytes() == payload
    assert (encrypted.stat().st_mode & 0o777) == 0o600
    assert (restored.stat().st_mode & 0o777) == 0o600


def test_cli_wrong_key_reports_authentication_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    source = tmp_path / "backup.dump.gz"
    source.write_bytes(b"compressed dump bytes")
    encrypted = tmp_path / "backup.sql.gz.enc"
    restored = tmp_path / "restored.dump.gz"
    monkeypatch.setenv("BACKUP_ENCRYPTION_KEY", "right-key")
    assert main(["encrypt", "--in", str(source), "--out", str(encrypted)]) == 0

    monkeypatch.setenv("BACKUP_ENCRYPTION_KEY", "wrong-key")
    assert main(["decrypt", "--in", str(encrypted), "--out", str(restored)]) == 1

    assert "failed authentication" in capsys.readouterr().err
    assert not restored.exists()


def test_cli_requires_a_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("BACKUP_ENCRYPTION_KEY", raising=False)

    code = main(
        [
            "decrypt",
            "--in",
            str(tmp_path / "missing.enc"),
            "--out",
            str(tmp_path / "restored.dump.gz"),
        ]
    )

    assert code == 1
    assert "BACKUP_ENCRYPTION_KEY is not set" in capsys.readouterr().err


def test_cli_accepts_explicit_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("BACKUP_ENCRYPTION_KEY", raising=False)
    source = tmp_path / "backup.dump.gz"
    source.write_bytes(b"compressed dump bytes")
    encrypted = tmp_path / "backup.sql.gz.enc"
    restored = tmp_path / "restored.dump.gz"

    args = ["--key", "explicit-key-0123456789"]
    assert main(["encrypt", "--in", str(source), "--out", str(encrypted), *args]) == 0
    assert main(["decrypt", "--in", str(encrypted), "--out", str(restored), *args]) == 0
    assert restored.read_bytes() == source.read_bytes()


def test_cli_missing_input_reports_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("BACKUP_ENCRYPTION_KEY", "cli-key-0123456789")
    restored = tmp_path / "restored.dump.gz"

    code = main(
        [
            "decrypt",
            "--in",
            str(tmp_path / "missing.sql.gz.enc"),
            "--out",
            str(restored),
        ]
    )

    assert code == 1
    assert "error:" in capsys.readouterr().err
    assert not restored.exists()
