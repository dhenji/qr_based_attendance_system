"""Password-change contract: partial questions 422, success rotates the session.

`AuthService.change_password` accepts an optional security question/answer
pair during the forced first-login change, but the guard for a *partial* pair
raised a class the module never imported. The documented 422
`password_policy_violation` contract (api-contracts.md) therefore died as a
`NameError` 500 instead. Ruff's F821 caught the missing import when the backend
gained its lint gate (ADR-094); these tests pin the contract through the HTTP
route, including the two complete cases so the guard cannot over-trigger.

The same handler bumps `users.token_version`, so the success body must be the
replacement token pair (issue #510): the old access/refresh tokens are dead and
the new ones work. Plain-admin activation additionally requires the question
when none is stored.
"""

from __future__ import annotations

from typing import Any

import pytest

from core.config import Settings
from core.security import create_refresh_token, hash_password, verify_password

from shared.enums import UserRole

from features.auth.constants import (
    SECURITY_ANSWER_MAX_LENGTH,
    SECURITY_QUESTION_MAX_LENGTH,
)
from features.auth.model import User
from tests.conftest import Factories

CURRENT_PASSWORD = "CurrentPass1!"
NEW_PASSWORD = "BrandNewPass2!"

# The factory default's `.local` address is special-use; a deliverable-looking
# one keeps the suite consistent with the other auth HTTP tests.
EMAIL = "change.password.subject@isu.edu.ph"

CHANGE_PASSWORD = "/api/auth/change-password"


async def _change(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    **extra: Any,
) -> tuple[int, Any]:
    user: User = await factories.user(
        email=EMAIL,
        password_hash=hash_password(CURRENT_PASSWORD),
    )
    user_id = user.id
    # Commit the seed: a failing request rolls the session back through the
    # api_client override, and the password assertions must still see the row.
    await factories.db.commit()
    response = await api_client.post(
        CHANGE_PASSWORD,
        json={
            "current_password": CURRENT_PASSWORD,
            "new_password": NEW_PASSWORD,
            **extra,
        },
        headers=await auth_headers(user),
    )
    return user_id, response


async def _assert_password_unchanged(test_db_session: Any, user_id: int) -> None:
    """The rejected request must leave the stored credential untouched."""

    stored = await test_db_session.get(User, user_id)
    assert stored is not None
    assert verify_password(CURRENT_PASSWORD, stored.password_hash)
    assert not verify_password(NEW_PASSWORD, stored.password_hash)


async def test_question_without_answer_is_a_policy_violation(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    test_db_session: Any,
) -> None:
    user_id, response = await _change(
        api_client, auth_headers, factories, security_question="First pet?"
    )

    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "password_policy_violation"
    # The client points at the field it needs to complete.
    assert detail["field"] == "security_question"
    await _assert_password_unchanged(test_db_session, user_id)


async def test_answer_without_question_is_a_policy_violation(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    test_db_session: Any,
) -> None:
    user_id, response = await _change(
        api_client, auth_headers, factories, security_answer="Rex"
    )

    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "password_policy_violation"
    assert detail["field"] == "security_question"
    await _assert_password_unchanged(test_db_session, user_id)


async def test_complete_pair_succeeds(
    api_client: Any, auth_headers: Any, factories: Factories
) -> None:
    _, response = await _change(
        api_client,
        auth_headers,
        factories,
        security_question="First pet?",
        security_answer="Rex",
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["access_token"]
    assert body["refresh_token"]
    assert body["must_change_password"] is False


async def test_no_pair_succeeds(
    api_client: Any, auth_headers: Any, factories: Factories
) -> None:
    """Students/professors keep the password-only forced change (factory default)."""

    _, response = await _change(api_client, auth_headers, factories)

    assert response.status_code == 200, response.text
    assert response.json()["access_token"]
    assert response.json()["refresh_token"]


# --- session rotation ---------------------------------------------------------
#
# The handler bumps `users.token_version`, which revokes every outstanding JWT —
# including the pair the request arrived with. The 200 body is that replacement
# pair; without it the caller's next request 401s and the SPA reports "session
# expired" after a successful change (issue #510).


async def test_change_password_revokes_the_old_pair_and_returns_a_live_one(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    settings: Settings,
) -> None:
    user: User = await factories.user(
        email=EMAIL, password_hash=hash_password(CURRENT_PASSWORD)
    )
    await factories.db.commit()
    old_headers = await auth_headers(user)
    old_refresh_token = create_refresh_token(
        user.id, settings, token_version=user.token_version or 0
    )

    changed = await api_client.post(
        CHANGE_PASSWORD,
        json={
            "current_password": CURRENT_PASSWORD,
            "new_password": NEW_PASSWORD,
            "security_question": "First pet?",
            "security_answer": "Rex",
        },
        headers=old_headers,
    )
    assert changed.status_code == 200, changed.text
    tokens = changed.json()
    new_headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    # The caller's old access token belongs to the revoked version.
    stale = await api_client.get("/api/auth/me", headers=old_headers)
    assert stale.status_code == 401, stale.text

    # The replacement pair is immediately usable and reflects the change.
    me = await api_client.get("/api/auth/me", headers=new_headers)
    assert me.status_code == 200, me.text
    body = me.json()
    assert body["must_change_password"] is False
    assert body["security_question_set"] is True

    # Refresh follows the same version check in both directions.
    old_refresh = await api_client.post(
        "/api/auth/refresh",
        json={"refresh_token": old_refresh_token},
    )
    assert old_refresh.status_code == 400, old_refresh.text

    new_refresh = await api_client.post(
        "/api/auth/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert new_refresh.status_code == 200, new_refresh.text
    assert new_refresh.json()["access_token"]


# --- forced activation requires the security question (plain admin) ----------


async def test_admin_activation_requires_the_security_question(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    test_db_session: Any,
) -> None:
    user: User = await factories.user(
        email=EMAIL,
        password_hash=hash_password(CURRENT_PASSWORD),
        role=UserRole.ADMIN.value,
        must_change_password=True,
    )
    await factories.db.commit()
    headers = await auth_headers(user)

    response = await api_client.post(
        CHANGE_PASSWORD,
        json={"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD},
        headers=headers,
    )

    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "password_policy_violation"
    assert detail["field"] == "security_question"

    await _assert_password_unchanged(test_db_session, user.id)
    stored = await test_db_session.get(User, user.id)
    assert stored is not None
    assert stored.must_change_password is True


async def test_admin_with_an_existing_question_can_skip_the_pair(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
) -> None:
    user: User = await factories.user(
        email=EMAIL,
        password_hash=hash_password(CURRENT_PASSWORD),
        role=UserRole.ADMIN.value,
        must_change_password=True,
        security_question_hash="First pet?",
        security_answer_hash=hash_password("Rex"),
    )
    await factories.db.commit()

    response = await api_client.post(
        CHANGE_PASSWORD,
        json={"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD},
        headers=await auth_headers(user),
    )

    assert response.status_code == 200, response.text
    assert response.json()["access_token"]


async def test_active_admin_profile_change_does_not_require_the_question(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
) -> None:
    """The new guard is scoped to activation, not every admin password write."""

    user: User = await factories.user(
        email=EMAIL,
        password_hash=hash_password(CURRENT_PASSWORD),
        role=UserRole.ADMIN.value,
        must_change_password=False,
    )
    await factories.db.commit()

    response = await api_client.post(
        CHANGE_PASSWORD,
        json={"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD},
        headers=await auth_headers(user),
    )

    assert response.status_code == 200, response.text
    assert response.json()["access_token"]


async def test_super_admin_activation_does_not_require_the_question(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
) -> None:
    """Super Admins recover with the break-glass code, not a question."""

    user: User = await factories.user(
        email=EMAIL,
        password_hash=hash_password(CURRENT_PASSWORD),
        role=UserRole.SUPER_ADMIN.value,
        must_change_password=True,
    )
    await factories.db.commit()

    response = await api_client.post(
        CHANGE_PASSWORD,
        json={"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD},
        headers=await auth_headers(user),
    )

    assert response.status_code == 200, response.text
    assert response.json()["access_token"]


@pytest.mark.parametrize(
    "extra",
    [
        {
            "security_question": "q" * (SECURITY_QUESTION_MAX_LENGTH + 1),
            "security_answer": "Rex",
        },
        {
            "security_question": "First pet?",
            "security_answer": "a" * (SECURITY_ANSWER_MAX_LENGTH + 1),
        },
    ],
    ids=["question", "answer"],
)
async def test_oversized_security_fields_are_rejected(
    api_client: Any,
    auth_headers: Any,
    factories: Factories,
    test_db_session: Any,
    extra: dict[str, str],
) -> None:
    """Schema bounds keep a write from overflowing the String(255) columns."""

    user_id, response = await _change(api_client, auth_headers, factories, **extra)

    assert response.status_code == 422, response.text
    await _assert_password_unchanged(test_db_session, user_id)
