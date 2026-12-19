from __future__ import annotations

import base64
import binascii
import json
from functools import lru_cache
from typing import Annotated

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def _validate_face_embedding_key(raw_key: SecretStr, setting_name: str) -> None:
    try:
        decoded = base64.b64decode(raw_key.get_secret_value().strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"{setting_name} must be valid base64") from exc
    if len(decoded) != 32:
        raise ValueError(f"{setting_name} must decode to 32 bytes")


class Settings(BaseSettings):
    app_name: str = "Attendly"
    debug: bool = False
    database_url: str = (
        "postgresql+asyncpg://postgres:postgres@localhost:5432/attendance_sys"
    )
    cors_origins: str = "http://localhost:5173"
    hmac_secret_key: str = ""

    # Client-IP resolution behind proxies. Empty (default) trusts nothing:
    # limiter keys and Turnstile use `request.client.host` exactly as
    # received. Set to the comma-separated CIDRs of your load balancer /
    # ingress when deployed behind one; the leftmost X-Forwarded-For entry is
    # then used, but ONLY when the direct peer is inside those CIDRs — an
    # untrusted peer's header is always ignored, otherwise any client could
    # pick its own rate-limit bucket.
    trusted_proxy_cidrs: str = ""

    jwt_secret: str = ""
    jwt_algorithm: str = "HS256"
    preauth_token_expire_minutes: int = 5
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7
    recovery_token_expire_minutes: int = 5

    # Account lockout fields
    lockout_attempts: int = 5
    # Base fallback; escalation table below takes precedence when non-empty.
    lockout_duration_minutes: int = 15
    # Comma-separated escalation table: duration (minutes) for the 1st, 2nd, ...
    # consecutive lockout. The last value caps all subsequent lockouts.
    lockout_escalation_minutes: str = "1,5,15,30,60,120"
    # Reset the escalation level after this many hours with no new lockout.
    lockout_recovery_hours: int = 24
    # Maximum temporary override an admin may grant, in minutes.
    lockout_override_max_minutes: int = 60

    # Face enrollment fields
    face_match_threshold: float = 0.70
    face_review_band_low: float = 0.65
    face_embedding_version: int = 1
    face_embedding_algorithm: str = "mediapipe-v1"
    # Face embedding model selection. "mobilefacenet" runs a local ONNX
    # MobileFaceNet (112x112) on the server; falls back to the landmark
    # pipeline only when the model is missing or fails to load.
    face_embedding_model: str = "mobilefacenet"
    mobilefacenet_model_path: str | None = None
    face_embedding_dim: int = 512
    face_input_size: int = 112
    face_embedding_normalize: str = "minus_one_one"
    # Server-side AES-256-GCM encryption for students.face_embedding at rest.
    # The legacy single key remains supported. A non-empty versioned keyring is
    # authoritative and enables staged rotation. All keys are base64-encoded
    # 32-byte values, separate from BACKUP_ENCRYPTION_KEY. Empty is allowed
    # only when DEBUG=true for non-biometric development paths.
    face_embedding_encryption_key: SecretStr = SecretStr("")
    face_embedding_encryption_key_version: int = 1
    # JSON map of envelope key versions to base64-encoded 32-byte keys. When
    # configured, this ring is authoritative; the single-key fields above
    # remain the backward-compatible path when the ring is empty.
    face_embedding_encryption_keys: Annotated[dict[int, SecretStr], NoDecode] = Field(
        default_factory=dict
    )

    # GPS / geofence hardening
    gps_review_accuracy_threshold: float = 100.0
    gps_hard_floor_meters: float = 1000.0
    geofence_uncertainty_cap_meters: float = 50.0

    # Idle session policy (minutes). Backend is the source of truth; the frontend
    # mirrors these for the warning modal and countdown. Role-specific so admin
    # sessions can be shorter than student sessions.
    idle_timeout_minutes_student: int = 45
    idle_timeout_minutes_professor: int = 30
    idle_timeout_minutes_admin: int = 15
    idle_warning_minutes: int = 5

    # Backup-attachment fields
    backup_storage_type: str = "local"
    backup_local_dir: str = "./backups"
    backup_s3_bucket: str = ""
    backup_s3_endpoint: str = ""
    backup_s3_prefix: str = "backups/"
    backup_encryption_key: str = ""
    backup_encryption_key_version: int = 1
    backup_retention_daily: int = 30
    backup_retention_monthly: int = 12
    backup_exclude_otp_codes: bool = False
    # Nightly full-backup schedule. 03:00 is what the admin System Settings
    # panel displays as the last backup time, and it clears the 02:00 risk
    # batch so the two heavy jobs never overlap.
    backup_cron: str = "0 3 * * *"

    # Attendance defaults (D13, geofence). The two window values mirror
    # `shared.constants.DEFAULT_PRESENT_WINDOW_MINUTES` /
    # `DEFAULT_LATE_WINDOW_MINUTES`, which is what an offering row defaults to;
    # core deliberately does not import `shared`, so keep the pair in step.
    default_present_window_minutes: int = 5
    default_late_window_minutes: int = 10
    default_geofence_radius_meters: int = 50
    # Per-student attempt cap for a single attendance session. 0 means
    # unlimited. New sessions inherit this when the professor does not set
    # an explicit value; legacy rows stay unlimited (backfilled to 0).
    default_attendance_attempt_limit: int = 3
    otp_expires_minutes: int = 5
    otp_max_attempts: int = 5
    # Wall-clock class times (`course_offerings.schedule_start_time` /
    # `schedule_end_time`) are naive local times: "09:00" means nine in the
    # morning wherever the class is held. This zone says where. The session
    # plan resolver (D93) interprets them here and converts to UTC on write,
    # so "today's meeting" is a local-calendar concept and every stored
    # timestamp stays UTC.
    #
    # UTC by default, matching the rest of the system's UTC-day semantics.
    # An unknown zone name warns and falls back to UTC (see
    # `core.timezones.resolve_timezone`) rather than failing the boot.
    institution_timezone: str = "UTC"

    # How early and how late a session may be opened (D94). A session may
    # only be opened while its class is running, so these two values are the
    # grace around that window: a professor who arrives before the class
    # starts, or who opens a class that is still running a few minutes past
    # its end, is let in.
    #
    # Both are the environment fallback for the `app_settings` rows an
    # administrator edits in Admin -> System Settings, exactly like the two
    # attendance windows and the geofence radius (D93).
    session_early_open_minutes: int = 30
    session_late_open_minutes: int = 0

    # Risk scoring (D35)
    risk_absence_rate_high: float = 0.30
    risk_absence_rate_medium: float = 0.15
    risk_streak_gaps_high: int = 3
    risk_sync_lag_high: int = 5
    risk_trend_negative: float = -0.05
    risk_batch_cron: str = "0 2 * * *"
    risk_batch_chunk_size: int = 1000
    risk_batch_workers: int = 4
    risk_batch_dry_run: bool = False

    # Background scheduler. `scheduler_enabled` is the kill switch for dev
    # (`uvicorn --reload` restarts the scheduler on every save) and for any
    # deployment that wants crons handled outside the API process.
    # `scheduler_timezone` is a zoneinfo name; an unknown one falls back to UTC
    # with a warning rather than failing the boot, because a slim container
    # image may ship without the tz database. `scheduler_misfire_grace_seconds`
    # is how long a delayed run is still worth starting.
    scheduler_enabled: bool = True
    scheduler_timezone: str = "UTC"
    scheduler_misfire_grace_seconds: int = 300

    # Attachment storage (excuse evidence). `s3` reuses the backup_* bucket and
    # credentials: the two features share one backend. `attachments_local_dir`
    # only applies to the `local` dev backend.
    attachments_storage_type: str = "local"
    attachments_max_bytes: int = 5242880
    attachments_local_dir: str = "./attachments"

    # Email / SMTP. An empty `smtp_host` disables delivery: `shared/email.py`
    # logs the message instead of connecting, so a deployment without a relay
    # still serves OTP codes and excuse notifications. `smtp_from` falls back to
    # `smtp_user` and then to a placeholder, so a From header is always present.
    # Deliberately unvalidated - mail is deployment config, not a boot
    # requirement, so unlike JWT_SECRET it must not fail Settings construction.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""
    smtp_start_tls: bool = True
    smtp_use_ssl: bool = False
    smtp_timeout_seconds: int = 10

    # Cloudflare Turnstile CAPTCHA (optional; empty = pass-through no-op)
    turnstile_secret_key: str = ""

    # Testing/benchmark + backup tuning
    benchmark_mode: bool = False
    backup_compression_level: int = 6

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        hide_input_in_errors=True,
    )

    @field_validator("face_embedding_encryption_keys", mode="before")
    @classmethod
    def parse_face_embedding_encryption_keys(cls, value: object) -> object:
        # Env/dotenv values arrive as raw strings (NoDecode skips pydantic-
        # settings' JSON decoder), so blank optional values become an empty
        # keyring while malformed JSON fails as a normal redacted
        # ValidationError instead of an uncaught SettingsError.
        if not isinstance(value, str):
            return value
        raw = value.strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(
                "FACE_EMBEDDING_ENCRYPTION_KEYS must be valid JSON"
            ) from exc
        if not isinstance(parsed, dict):
            raise ValueError(
                "FACE_EMBEDDING_ENCRYPTION_KEYS must be a JSON object mapping "
                "key versions to base64 keys"
            )
        return parsed

    @model_validator(mode="after")
    def require_jwt_secret_in_prod(self) -> "Settings":
        if not self.debug and not self.jwt_secret:
            raise ValueError("JWT_SECRET must be set when DEBUG=false")

        return self

    @model_validator(mode="after")
    def validate_face_embedding_encryption(self) -> "Settings":
        active_version = self.face_embedding_encryption_key_version
        if (
            isinstance(active_version, bool)
            or not isinstance(active_version, int)
            or not 1 <= active_version <= 0xFFFFFFFF
        ):
            raise ValueError(
                "FACE_EMBEDDING_ENCRYPTION_KEY_VERSION must be a positive 32-bit integer"
            )

        keyring = self.face_embedding_encryption_keys
        if keyring:
            for version, raw_key in keyring.items():
                if (
                    isinstance(version, bool)
                    or not isinstance(version, int)
                    or not 1 <= version <= 0xFFFFFFFF
                ):
                    raise ValueError(
                        "FACE_EMBEDDING_ENCRYPTION_KEYS versions must be positive "
                        "32-bit integers"
                    )
                _validate_face_embedding_key(
                    raw_key, f"FACE_EMBEDDING_ENCRYPTION_KEYS[{version}]"
                )
            if active_version not in keyring:
                raise ValueError(
                    "FACE_EMBEDDING_ENCRYPTION_KEYS must contain the active "
                    "FACE_EMBEDDING_ENCRYPTION_KEY_VERSION"
                )
        else:
            raw_key = self.face_embedding_encryption_key
            if raw_key.get_secret_value().strip():
                _validate_face_embedding_key(raw_key, "FACE_EMBEDDING_ENCRYPTION_KEY")
            elif not self.debug:
                raise ValueError(
                    "FACE_EMBEDDING_ENCRYPTION_KEY or "
                    "FACE_EMBEDDING_ENCRYPTION_KEYS must be set when DEBUG=false"
                )

        return self

    @model_validator(mode="after")
    def validate_gps_thresholds(self) -> "Settings":
        # Keep the three GPS thresholds internally consistent so a
        # misconfigured deployment fails fast instead of silently producing
        # an unreachable review band or a neutralised geofence.
        if self.gps_hard_floor_meters <= 0:
            raise ValueError("gps_hard_floor_meters must be > 0")
        if self.gps_review_accuracy_threshold <= 0:
            raise ValueError("gps_review_accuracy_threshold must be > 0")
        if self.gps_review_accuracy_threshold > self.gps_hard_floor_meters:
            raise ValueError(
                "gps_review_accuracy_threshold must be <= gps_hard_floor_meters"
            )
        if self.geofence_uncertainty_cap_meters <= 0:
            raise ValueError("geofence_uncertainty_cap_meters must be > 0")
        if self.geofence_uncertainty_cap_meters > self.gps_review_accuracy_threshold:
            raise ValueError(
                "geofence_uncertainty_cap_meters must be <= gps_review_accuracy_threshold"
            )

        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
