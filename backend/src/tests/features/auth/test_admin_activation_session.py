"""A newly activated admin keeps a live session (issue #510).

First-time activation is: admin gets a temporary password with
`must_change_password=true`, logs in with email + password + emailed OTP, then
sets a permanent password and security question. `change_password` bumps
`users.token_version` to revoke every outstanding JWT, so the route must also
return the replacement pair for the client that performed the change.

Before the fix it answered `204 No Content`: the SPA kept the revoked pair, the
first admin request 401'd, its refresh failed on the same version mismatch, and
the app reported "session expired" after a successful password change. This
test pins the whole lifecycle through the real HTTP stack, including the login
OTP exchange (`test_login_otp.py`'s seeded-code pattern).
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from core.security import hash_otp, hash_password

from shared.enums import OtpPurpose, UserRole

from features.auth.model import OtpCodes
from tests.conftest import Factories

TEMP_PASSWORD = "TempPass1!"
NEW_PASSWORD = "PermanentPass2!"
QUESTION = "What was the name of your first pet?"
ANSWER = "Rex"
KNOWN_CODE = "123456"
EMAIL = "fresh.admin@isu.edu.ph"


async def _seed_login_otp(session: AsyncSession, email: str) -> None:
    """Seed a known LOGIN code after `login()` minted the unknowable real one.

    `verify_otp` consumes the newest unconsumed row, so this code is what the
    verify step exchanges.
    """

    session.add(
        OtpCodes(
            email=email.lower(),
            purpose=OtpPurpose.LOGIN.value,
            otp_hash=hash_otp(KNOWN_CODE),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )
    )
    await session.flush()


async def test_first_time_admin_activation_ends_with_a_live_session(
    api_client: Any, factories: Factories, test_db_session: AsyncSession
) -> None:
    await factories.user(
        email=EMAIL,
        password_hash=hash_password(TEMP_PASSWORD),
        role=UserRole.ADMIN.value,
        must_change_password=True,
    )
    await factories.db.commit()

    # 1. Temp password is accepted but only mints the OTP challenge.
    login = await api_client.post(
        "/api/auth/login", json={"email": EMAIL, "password": TEMP_PASSWORD}
    )
    assert login.status_code == 200, login.text
    assert login.json()["otp_pending"] is True
    assert login.json().get("access_token") is None

    # 2. Exchange the emailed code for the first real pair.
    await _seed_login_otp(test_db_session, EMAIL)
    await test_db_session.commit()
    verified = await api_client.post(
        "/api/auth/login/verify",
        json={"otp_token": login.json()["otp_token"], "code": KNOWN_CODE},
    )
    assert verified.status_code == 200, verified.text
    login_tokens = verified.json()
    login_headers = {"Authorization": f"Bearer {login_tokens['access_token']}"}

    before = await api_client.get("/api/auth/me", headers=login_headers)
    assert before.status_code == 200, before.text
    assert before.json()["role"] == UserRole.ADMIN.value
    assert before.json()["must_change_password"] is True
    assert before.json()["security_question_set"] is False

    # 3. Activation saves the password + question and hands back a live pair.
    changed = await api_client.post(
        "/api/auth/change-password",
        json={
            "current_password": TEMP_PASSWORD,
            "new_password": NEW_PASSWORD,
            "security_question": QUESTION,
            "security_answer": ANSWER,
        },
        headers=login_headers,
    )
    assert changed.status_code == 200, changed.text
    tokens = changed.json()
    assert tokens["access_token"]
    assert tokens["refresh_token"]
    assert tokens["must_change_password"] is False
    new_headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    # 4. The replacement pair is the admin's session: role kept, setup cleared.
    after = await api_client.get("/api/auth/me", headers=new_headers)
    assert after.status_code == 200, after.text
    body = after.json()
    assert body["role"] == UserRole.ADMIN.value
    assert body["must_change_password"] is False
    assert body["security_question_set"] is True

    # Role-gated access works with the replacement pair, not just /auth/me.
    dashboard = await api_client.get("/api/admin/dashboard", headers=new_headers)
    assert dashboard.status_code == 200, dashboard.text

    # 5. Rotation revokes the pre-change pair in both directions.
    stale_access = await api_client.get("/api/auth/me", headers=login_headers)
    assert stale_access.status_code == 401, stale_access.text

    stale_refresh = await api_client.post(
        "/api/auth/refresh",
        json={"refresh_token": login_tokens["refresh_token"]},
    )
    assert stale_refresh.status_code == 400, stale_refresh.text

    # 6. The new refresh token survives a page reload / proactive refresh.
    refreshed = await api_client.post(
        "/api/auth/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["access_token"]

    # 7. The temporary credential is dead; the permanent one starts a new login.
    old_password = await api_client.post(
        "/api/auth/login", json={"email": EMAIL, "password": TEMP_PASSWORD}
    )
    assert old_password.status_code == 400, old_password.text

    new_password = await api_client.post(
        "/api/auth/login", json={"email": EMAIL, "password": NEW_PASSWORD}
    )
    assert new_password.status_code == 200, new_password.text
    assert new_password.json()["otp_pending"] is True
