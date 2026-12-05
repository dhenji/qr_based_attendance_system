"""Admin account management across the users/students/professors join.

The admin roster is three views on one account table: this module owns
`/admin/users` (the `User` row), while `features.student` and
`features.professor` own the profile-row views. Role authority lives in
`shared/user_management_policy.py`: an admin may not create or manage another
admin/super-admin, and restricted viewers see targets masked. A new account
gets a temporary password; re-creating an archived login reclaims that row
instead of duplicating the email (D72/D73).
"""

from __future__ import annotations

import secrets
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.exceptions import ForbiddenException
from core.security import hash_password

from shared.accounts import Account, account_from_row, account_query
from shared.audit import record_audit
from shared.base import BaseCRUD
from shared.enums import AuditAction, AuditEntity, UserRole
from shared.pagination import PaginatedResponse
from shared.query import ilike_any
from shared.user_management_policy import (
    can_assign_role,
    can_manage_target,
    hide_sensitive_fields,
)

from features.admin.constants import TEMP_PASSWORD_LENGTH
from features.admin.exceptions import (
    AdminUserNotFound,
    EmailAlreadyExists,
    RosterLinkImpossible,
    SelfDeactivationForbidden,
)
from features.admin.schema import (
    AdminUserCreate,
    AdminUserCreateResponse,
    AdminUserRead,
)
from features.auth.model import MfaBackupCodes, User
from features.professor.model import Professor
from features.student.model import Student


@dataclass(frozen=True)
class _RosterHandle:
    """A roster a newly created account can be linked into.

    `label` is the role name `RosterLinkImpossible` reports back, so a failed
    link says "student"/"professor" rather than leaking a model name.
    """

    handle: BaseCRUD[Student] | BaseCRUD[Professor]
    label: str


def _users_filters(
    search: str | None, role: UserRole | None, is_active: bool | None
) -> list[Any]:
    filters: list[Any] = []

    if role is not None:
        filters.append(User.role == role.value)

    if is_active is not None:
        filters.append(User.is_active == is_active)

    if search:
        filters.append(
            ilike_any(
                search.strip(),
                User.email,
                Student.first_name,
                Student.last_name,
                Professor.first_name,
                Professor.last_name,
            )
        )

    return filters


def _to_admin_user_read(
    user: User,
    account: Account,
    *,
    viewer_role: UserRole | str | None = None,
    actor_id: int | None = None,
) -> AdminUserRead:
    target_role = UserRole(user.role)
    sensitive = hide_sensitive_fields(
        viewer_role, target_role, actor_id=actor_id, target_id=user.id
    )
    return AdminUserRead(
        id=user.id,
        email=None if sensitive else user.email,
        role=target_role,
        first_name=None if sensitive else account.first_name,
        last_name=None if sensitive else account.last_name,
        is_active=user.is_active,
        must_change_password=user.must_change_password,
        last_login=user.last_login,
        created_at=user.created_at,
    )


class AdminService:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._users: BaseCRUD[User] = BaseCRUD(User, session)
        self._students: BaseCRUD[Student] = BaseCRUD(Student, session)
        self._professors: BaseCRUD[Professor] = BaseCRUD(Professor, session)

    async def _resolve_actor_role(
        self,
        *,
        actor_id: int | None = None,
        viewer_role: UserRole | str | None = None,
        actor_role: UserRole | str | None = None,
    ) -> UserRole:
        if actor_role is not None:
            return (
                UserRole(actor_role)
                if not isinstance(actor_role, UserRole)
                else actor_role
            )
        if viewer_role is not None:
            return (
                UserRole(viewer_role)
                if not isinstance(viewer_role, UserRole)
                else viewer_role
            )
        if actor_id is not None:
            try:
                user: User | None = await self._users.get(actor_id)
            except AttributeError:
                user = None
            if user is not None:
                return UserRole(user.role)
        return UserRole.SUPER_ADMIN

    async def create_user(
        self,
        *,
        payload: AdminUserCreate,
        actor_id: int | None = None,
        viewer_role: UserRole | str | None = None,
        actor_role: UserRole | str | None = None,
    ) -> AdminUserCreateResponse:
        """Create a login account and attach it to an active roster row.

        Role assignment is checked before anything is written
        (`can_assign_role`), so an admin cannot mint a peer or a super-admin.
        A matching inactive row is reclaimed with a fresh temporary password
        rather than duplicated; the 409 for a live email is the only duplicate
        error (D72/D73).
        """
        normalized: str = payload.email.lower()

        resolved_actor_role = await self._resolve_actor_role(
            actor_id=actor_id, viewer_role=viewer_role, actor_role=actor_role
        )
        if not can_assign_role(resolved_actor_role, payload.role):
            raise ForbiddenException()

        existing: User | None = await self._users.get_by(email=normalized)

        if existing is not None and existing.is_active:
            raise EmailAlreadyExists()

        temp_password: str = secrets.token_urlsafe(TEMP_PASSWORD_LENGTH)

        if existing is None:
            user: User = await self._users.create(
                email=normalized,
                password_hash=hash_password(temp_password),
                role=payload.role.value,
                must_change_password=True,
            )

            roster: _RosterHandle | None = self._roster_handles().get(payload.role)

            if roster is not None:
                await self._link_roster(
                    roster.handle, email=normalized, user_id=user.id, role=roster.label
                )

            # Account creation is a privilege grant, so it belongs in the trail.
            # `performed_by` is the super_admin; `entity_id` is the new account.
            await record_audit(
                self._session,
                actor_id=actor_id,
                action=AuditAction.CREATE,
                entity_type=AuditEntity.USER,
                entity_id=user.id,
                new_value={
                    "email": normalized,
                    "role": user.role,
                    "is_active": user.is_active,
                    "must_change_password": True,
                },
            )
        else:
            # Inactive login for this email (e.g. orphaned by a roster
            # hard-delete): revive it for the fresh roster row. Eligibility is
            # checked BEFORE the first write, so a ban without a live,
            # unclaimed roster row stays dead with the session untouched —
            # `_link_roster`'s own query would autoflush pending writes.
            roster = self._roster_handles().get(payload.role)
            record: Student | Professor | None = None

            if roster is not None:
                record = await roster.handle.get_by(email=normalized, is_active=True)

                if record is None or record.user_id is not None:
                    raise RosterLinkImpossible(roster.label)

            user = existing
            user.password_hash = hash_password(temp_password)
            user.role = payload.role.value
            user.is_active = True
            user.must_change_password = True
            user.failed_login_attempts = 0
            user.is_locked = False
            user.locked_at = None
            # The new holder must not inherit the old holder's second factor.
            now: datetime = datetime.now(timezone.utc)
            outstanding: Sequence[MfaBackupCodes] = (
                await self._session.scalars(
                    select(MfaBackupCodes).where(
                        MfaBackupCodes.user_id == user.id,
                        MfaBackupCodes.used_at.is_(None),
                    )
                )
            ).all()

            for code in outstanding:
                code.used_at = now

            user.mfa_enabled = False
            user.mfa_secret = None

            if record is not None:
                record.user_id = user.id

            await record_audit(
                self._session,
                actor_id=actor_id,
                action=AuditAction.UPDATE,
                entity_type=AuditEntity.USER,
                entity_id=user.id,
                old_value={"is_active": False},
                new_value={"is_active": True},
            )

        return AdminUserCreateResponse(
            id=user.id,
            email=user.email,
            role=UserRole(user.role),
            first_name=payload.first_name,
            last_name=payload.last_name,
            is_active=user.is_active,
            must_change_password=user.must_change_password,
            last_login=user.last_login,
            created_at=user.created_at,
            temp_password=temp_password,
        )

    async def list_users(
        self,
        *,
        search: str | None,
        role: UserRole | None,
        is_active: bool | None,
        page: int,
        size: int,
        actor_id: int | None = None,
        viewer_role: UserRole | str | None = None,
        actor_role: UserRole | str | None = None,
    ) -> PaginatedResponse[AdminUserRead]:
        resolved_viewer_role = await self._resolve_actor_role(
            actor_id=actor_id, viewer_role=viewer_role, actor_role=actor_role
        )

        filters = _users_filters(search, role, is_active)
        stmt: Select[Any] = account_query()
        if resolved_viewer_role == UserRole.ADMIN:
            stmt = stmt.where(User.role != UserRole.SUPER_ADMIN.value)
        if filters:
            stmt = stmt.where(*filters)

        total: int = (
            await self._session.scalar(
                select(func.count()).select_from(stmt.subquery())
            )
            or 0
        )

        rows: Sequence[Any] = (
            await self._session.execute(
                stmt.order_by(User.id).offset((page - 1) * size).limit(size)
            )
        ).all()

        return PaginatedResponse[AdminUserRead](
            items=[
                _to_admin_user_read(
                    row[0],
                    account_from_row(row),
                    viewer_role=resolved_viewer_role,
                    actor_id=actor_id,
                )
                for row in rows
            ],
            total=total,
            page=page,
            size=size,
        )

    async def deactivate_user(
        self,
        *,
        actor_id: int | None = None,
        user_id: int,
        viewer_role: UserRole | str | None = None,
        actor_role: UserRole | str | None = None,
    ) -> None:
        if actor_id is not None and actor_id == user_id:
            raise SelfDeactivationForbidden()

        user: User | None = await self._users.get(user_id)

        if user is None:
            raise AdminUserNotFound()

        resolved_actor_role = await self._resolve_actor_role(
            actor_id=actor_id, viewer_role=viewer_role, actor_role=actor_role
        )
        if not can_manage_target(resolved_actor_role, UserRole(user.role)):
            raise ForbiddenException()

        user.is_active = False
        user.token_version = (user.token_version or 0) + 1
        await self._session.flush()

    async def reactivate_user(
        self,
        *,
        actor_id: int | None = None,
        user_id: int,
        viewer_role: UserRole | str | None = None,
        actor_role: UserRole | str | None = None,
    ) -> None:
        if actor_id is not None and actor_id == user_id:
            raise SelfDeactivationForbidden()

        user: User | None = await self._users.get(user_id)

        if user is None:
            raise AdminUserNotFound()

        resolved_actor_role = await self._resolve_actor_role(
            actor_id=actor_id, viewer_role=viewer_role, actor_role=actor_role
        )
        if not can_manage_target(resolved_actor_role, UserRole(user.role)):
            raise ForbiddenException()

        user.is_active = True
        user.token_version = (user.token_version or 0) + 1
        await self._session.flush()

    def _roster_handles(self) -> dict[UserRole, _RosterHandle]:
        """Role -> the roster a new account should be linked into."""
        return {
            UserRole.STUDENT: _RosterHandle(self._students, "student"),
            UserRole.PROFESSOR: _RosterHandle(self._professors, "professor"),
        }

    async def _link_roster(
        self,
        roster: BaseCRUD[Student] | BaseCRUD[Professor],
        *,
        email: str,
        user_id: int,
        role: str,
    ) -> None:
        """Attach a freshly created account to its active, unclaimed roster row.

        Raises RosterLinkImpossible (409) rather than leaving the user unlinked,
        which would make /auth/me unable to resolve first/last name or claim
        status and would block the claim-based /auth/register flow.
        """

        record: Student | Professor | None = await roster.get_by(
            email=email, is_active=True
        )

        if record is None or record.user_id is not None:
            raise RosterLinkImpossible(role)

        record.user_id = user_id
