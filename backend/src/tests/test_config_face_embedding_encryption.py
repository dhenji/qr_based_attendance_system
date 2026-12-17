"""Settings validation for face-embedding encryption at rest (D28/T9)."""

from __future__ import annotations

import base64

import pytest
from pydantic import ValidationError

from core.config import Settings

from tests.conftest import TEST_FACE_EMBEDDING_ENCRYPTION_KEY, TEST_JWT_SECRET


def _settings(**overrides: object) -> Settings:
    values: dict[str, object] = {
        "debug": True,
        "jwt_secret": TEST_JWT_SECRET,
        "face_embedding_encryption_key": TEST_FACE_EMBEDDING_ENCRYPTION_KEY,
        "face_embedding_encryption_key_version": 1,
    }
    values.update(overrides)
    return Settings(**values)


def test_production_requires_embedding_key() -> None:
    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEY"):
        _settings(debug=False, face_embedding_encryption_key="")


def test_production_accepts_valid_embedding_key() -> None:
    cfg = _settings(debug=False)

    assert cfg.face_embedding_encryption_key == TEST_FACE_EMBEDDING_ENCRYPTION_KEY


@pytest.mark.parametrize(
    "key",
    [
        "not base64!",
        base64.b64encode(b"too-short").decode("ascii"),
        base64.b64encode(bytes(33)).decode("ascii"),
    ],
)
def test_malformed_embedding_key_fails_validation_in_any_mode(key: str) -> None:
    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEY"):
        _settings(debug=True, face_embedding_encryption_key=key)
    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEY"):
        _settings(debug=False, face_embedding_encryption_key=key)


@pytest.mark.parametrize("version", [0, -1, 0x100000000])
def test_embedding_key_version_must_be_positive_32_bit(version: int) -> None:
    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEY_VERSION"):
        _settings(face_embedding_encryption_key_version=version)


def test_debug_may_boot_without_key_for_non_biometric_paths() -> None:
    cfg = _settings(debug=True, face_embedding_encryption_key="")

    assert cfg.face_embedding_encryption_key == ""


def test_environment_variable_names_are_read(monkeypatch: pytest.MonkeyPatch) -> None:
    custom_key = base64.b64encode(bytes(range(32, 64))).decode("ascii")
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEY", custom_key)
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEY_VERSION", "9")

    cfg = Settings(
        _env_file=None,
        debug=True,
        jwt_secret=TEST_JWT_SECRET,
    )

    assert cfg.face_embedding_encryption_key == custom_key
    assert cfg.face_embedding_encryption_key_version == 9
