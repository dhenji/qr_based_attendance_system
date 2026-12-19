"""Settings validation for face-embedding encryption at rest (D28/T9)."""

from __future__ import annotations

import base64
import json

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

    assert (
        cfg.face_embedding_encryption_key.get_secret_value()
        == TEST_FACE_EMBEDDING_ENCRYPTION_KEY
    )


def test_production_accepts_keyring_without_legacy_single_key() -> None:
    cfg = _settings(
        debug=False,
        face_embedding_encryption_key="",
        face_embedding_encryption_keys={
            1: TEST_FACE_EMBEDDING_ENCRYPTION_KEY,
            2: base64.b64encode(bytes(range(32))).decode("ascii"),
        },
        face_embedding_encryption_key_version=2,
    )

    assert cfg.face_embedding_encryption_key_version == 2
    assert set(cfg.face_embedding_encryption_keys) == {1, 2}


def test_keyring_requires_the_active_version() -> None:
    with pytest.raises(ValidationError, match="must contain the active"):
        _settings(
            face_embedding_encryption_keys={
                1: TEST_FACE_EMBEDDING_ENCRYPTION_KEY,
            },
            face_embedding_encryption_key_version=2,
        )


@pytest.mark.parametrize(
    "keyring",
    [
        {0: TEST_FACE_EMBEDDING_ENCRYPTION_KEY},
        {0x100000000: TEST_FACE_EMBEDDING_ENCRYPTION_KEY},
        {1: "not base64!"},
        {1: base64.b64encode(b"too-short").decode("ascii")},
    ],
)
def test_invalid_keyring_values_fail_validation(keyring: dict[int, str]) -> None:
    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEYS"):
        _settings(face_embedding_encryption_keys=keyring)


def test_embedding_key_secrets_are_redacted_from_validation_errors() -> None:
    secret = "not-a-real-key-but-sensitive"
    for overrides in (
        {"face_embedding_encryption_key": secret},
        {"face_embedding_encryption_keys": {1: secret}},
    ):
        with pytest.raises(ValidationError) as exc_info:
            _settings(**overrides)

        assert secret not in str(exc_info.value)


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

    assert cfg.face_embedding_encryption_key.get_secret_value() == ""


def test_environment_variable_names_are_read(monkeypatch: pytest.MonkeyPatch) -> None:
    custom_key = base64.b64encode(bytes(range(32, 64))).decode("ascii")
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEY", custom_key)
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEY_VERSION", "9")

    cfg = Settings(
        _env_file=None,
        debug=True,
        jwt_secret=TEST_JWT_SECRET,
    )

    assert cfg.face_embedding_encryption_key.get_secret_value() == custom_key
    assert cfg.face_embedding_encryption_key_version == 9


def test_environment_keyring_is_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    key_one = TEST_FACE_EMBEDDING_ENCRYPTION_KEY
    key_two = base64.b64encode(bytes(range(32))).decode("ascii")
    monkeypatch.setenv(
        "FACE_EMBEDDING_ENCRYPTION_KEYS",
        json.dumps({"1": key_one, "2": key_two}),
    )
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEY_VERSION", "2")

    cfg = Settings(_env_file=None, debug=True, jwt_secret=TEST_JWT_SECRET)

    assert {
        version: key.get_secret_value()
        for version, key in cfg.face_embedding_encryption_keys.items()
    } == {1: key_one, 2: key_two}
    assert cfg.face_embedding_encryption_key_version == 2


@pytest.mark.parametrize("raw", ["", "   "])
def test_environment_blank_keyring_is_treated_as_unset(
    monkeypatch: pytest.MonkeyPatch, raw: str
) -> None:
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEYS", raw)

    cfg = Settings(_env_file=None, debug=True, jwt_secret=TEST_JWT_SECRET)

    assert cfg.face_embedding_encryption_keys == {}
    assert (
        cfg.face_embedding_encryption_key.get_secret_value()
        == TEST_FACE_EMBEDDING_ENCRYPTION_KEY
    )


@pytest.mark.parametrize("raw", ["{bad", "[]", '"text"', "null"])
def test_environment_non_object_keyring_fails_validation(
    monkeypatch: pytest.MonkeyPatch, raw: str
) -> None:
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEYS", raw)

    with pytest.raises(ValidationError, match="FACE_EMBEDDING_ENCRYPTION_KEYS"):
        Settings(_env_file=None, debug=True, jwt_secret=TEST_JWT_SECRET)


def test_malformed_environment_keyring_does_not_echo_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret = "sensitive-key-material"
    monkeypatch.setenv("FACE_EMBEDDING_ENCRYPTION_KEYS", f'{{"1":"{secret}"')

    with pytest.raises(ValidationError) as exc_info:
        Settings(_env_file=None, debug=True, jwt_secret=TEST_JWT_SECRET)

    assert secret not in str(exc_info.value)
