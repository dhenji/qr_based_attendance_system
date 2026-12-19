# Coding Standards — QR Attendance System

> Style and convention rules for backend (Python/FastAPI) and frontend (TypeScript/Svelte 5).
> Consistent with [AGENTS.md](../../AGENTS.md) conventions.

---

## Table of Contents

1. [Python (Backend)](#1-python-backend)
   1.1. [Style Guide](#11-style-guide)
   1.2. [Formatting Rules](#12-formatting-rules)
   1.3. [Function & Method Design](#13-function--method-design)
   1.4. [Import Order](#14-import-order)
   1.5. [Model Conventions](#15-model-conventions)
   1.6. [Schema Conventions (Pydantic)](#16-schema-conventions-pydantic)
   1.7. [Service Conventions](#17-service-conventions)
   1.8. [Router Conventions](#18-router-conventions)
   1.9. [Admin CRUD Slice Template](#19-admin-crud-slice-template)
   1.10. [Docstrings](#110-docstrings)
2. [TypeScript / Svelte 5 (Frontend)](#2-typescript--svelte-5-frontend)
   2.1. [Runes Mode (Required)](#21-runes-mode-required)
   2.2. [Rune Reference](#22-rune-reference)
   2.3. [TypeScript Conventions](#23-typescript-conventions)
   2.4. [Svelte Component Conventions](#24-svelte-component-conventions)
   2.5. [File Organization (Feature Slices)](#25-file-organization-feature-slices)
   2.6. [Import Paths](#26-import-paths)
   2.6.1. [Endpoint mocks](#261-endpoint-mocks)
   2.7. [Shared Utilities](#27-shared-utilities)
   2.8. [Shared List Controls and Request Races](#28-shared-list-controls-and-request-races)
   2.9. [Page Component Decomposition](#29-page-component-decomposition)
   2.10. [Component Test Filenames](#210-component-test-filenames)
   2.11. [Client-Load Convention](#211-client-load-convention)
3. [Naming Conventions](#3-naming-conventions)
   3.1. [Backend](#31-backend)
   3.2. [Frontend](#32-frontend)
   3.3. [Slice, Route, and Settings Naming](#33-slice-route-and-settings-naming)
4. [Git & PR Conventions](#4-git--pr-conventions)
5. [Testing Standards](#5-testing-standards)
6. [Environment Variables](#6-environment-variables)
7. [Documentation Standards](#7-documentation-standards)
8. [Type Safety](#8-type-safety)

---

## 1. Python (Backend)

### 1.1 Style Guide

Follow **Ruff** conventions. Ruff **is installed and enforced** (ADR-094):
configuration lives in `backend/pyproject.toml`, and the `lint` CI job runs
`ruff check` and `ruff format --check` from `backend/`. The enforced rules:

- **Line length:** 88 characters (`line-length = 88`). `ruff format` wraps code
  to 88 columns; E501 is not selected because the formatter owns the target and
  its residue is long strings/comments/docstrings it cannot split.
- **Quotes:** double quotes for strings (the formatter's default quote style).
- **Imports:** sorted by ruff's isort rules in the five-group order documented
  in §1.4 — standard library, third-party, `core`, `shared`, `features`. `api`,
  `tests`, and the `main` entry point are first-party too and sort inside that
  final local section. Put `from __future__ import annotations` at the top of
  every module.
- **Trailing commas:** yes on multi-line collections and function signatures
  (the formatter's magic trailing comma).
- **Rule set:** `select = ["E", "F", "I"]` — pycodestyle errors, pyflakes,
  isort. Two exemptions live in `backend/pyproject.toml`: `alembic/versions/`
  is excluded from lint and format (applied migrations are frozen history,
  ADR-065), and `**/constants.py` keeps F401 off because those modules
  re-export shared bounds by design (§1.9).
- **Type hints:** required on all function signatures (args + return). Use
  `X | None` over `Optional[X]`. This remains a review rule — it is not yet
  lint-enforced.

Editor defaults live in `.editorconfig` at the repository root: UTF-8, LF, a
final newline, 4-space Python indentation, and tabs for the frontend.

Run the checks locally from `backend/` (`ruff` is pinned in
`backend/requirements.txt`, so `.venv/bin/ruff` matches CI):

```bash
ruff check .          # lint; add --fix for the safe auto-fixes
ruff format .         # format in place
ruff format --check . # verify formatting without writing (what CI runs)
```

### 1.2 Formatting Rules

| Rule                | Example                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| Double quotes       | `"hello"` not `'hello'`                                                                 |
| f-strings preferred | `f"User {user.id}"` not `"User %s" % user.id`                                           |
| No wildcard imports | `from features.student.model import Student` not `from features.student.model import *` |
| Max line length 88  | `ruff format` wraps code; E501 is not selected (long strings/comments may exceed 88)   |
| Trailing commas     | On multi-line collections/signatures; `ruff format` adds them                           |

### 1.3 Function & Method Design

- **Single responsibility**: Functions/methods should do one thing. If a function exceeds ~30 lines or has multiple logical steps, **extract helper functions** (private `_snake_case` methods or module-level functions).
- **Complexity guidelines** — maintainability triggers, not an automatic formatting gate. Ruff does not measure function length; these are enforced in review.
  - **~30 lines** is the extraction trigger. A longer function is a prompt to look for a helper, not a lint failure.
  - **Two levels of abstraction** in one function (HTTP-shaped orchestration next to row-level arithmetic, or request parsing next to policy decisions) is a stronger signal than raw line count.
  - **80 lines** is the review trigger. A function that large must be explicitly reviewed in the PR: the reviewer should see either a decomposition plan or a concrete reason it is indivisible (one cohesive algorithm, a long flat dispatch table).
  - **Extraction must improve responsibility boundaries**, not merely reduce a line count. Moving three adjacent statements into `_step_two()` is not a decomposition.
  - **Do not extract trivial operations.** A one-line predicate or a single attribute read earns a name only when the name is reused or carries business meaning.
  - **Preserve naming and business context.** Name an extracted helper for the rule it implements (`_require_no_duplicate_scan`), never for its position (`_part_two`).
- **Prefer `match` / dictionary dispatch over `if/elif/else` chains** when branching on a value:
  ```python
  # GOOD: dictionary dispatch
  _HANDLERS = {
      UserRole.STUDENT: _handle_student,
      UserRole.PROFESSOR: _handle_professor,
      UserRole.ADMIN: _handle_admin,
  }
  handler = _HANDLERS.get(role, _handle_default)
  return await handler(...)

  # GOOD: match (Python 3.10+)
  match role:
      case UserRole.STUDENT: return await _handle_student(...)
      case UserRole.PROFESSOR: return await _handle_professor(...)
      case _: return await _handle_default(...)

  # AVOID: long if/elif chains
  ```
- **Modern Python**: use `X | None` not `Optional[X]`, `list[T]` not `List[T]`, `dict[K, V]` not `Dict[K, V]`, `@dataclass`/`@dataclass(kw_only=True)` for data carriers, `from __future__ import annotations` at top of files.
- **Early returns / guard clauses** over nested blocks.
- **Private helpers** prefixed with `_` — module-level for pure logic, `self._method` for service-internal.
- **Extract shared logic to `shared/`**: If the same helper logic appears in **two or more feature modules**, move it to a module under `src/shared/` (e.g., `shared/validators.py`, `shared/utils.py`, `shared/csv_import.py`) and import it. Avoid copy-pasting logic across slices.
  - Examples already in codebase: `shared/csv_import.py` (parsing + email validation), `shared/validators.py`, `shared/enums.py`, `shared/pagination.py` (bounds, `normalize_paging`, `paginate_scalars`), `shared/query.py` (`apply_if`, `ilike_any`, `ilike_search`), `shared/datetimes.py` (`ensure_aware`, `end_of_day`), `shared/rate_limit.py`, `shared/assignments.py` (`active_assignment_clause`), `shared/accounts.py` (`Account`, `account_query`, `account_from_row`).
  - New shared helpers should be **pure functions** (no DB session) or **session-accepting functions** with clear signatures.
- **No inline magic values**: All field bounds, limits, thresholds, and config-like constants live in **`constants.py`** files:
  - Per-slice: `features/<slice>/constants.py` (e.g., `CODE_MAX_LENGTH`, `TOTAL_YEARS_MAX`)
  - Shared: `shared/pagination.py` (`DEFAULT_PAGE`, `MAX_PAGE_SIZE`, `SEARCH_MAX_LENGTH`)
  - Shared: `shared/enums.py` for `StrEnum` values
  - Auth-specific: `features/auth/constants.py` (`BACKUP_CODE_COUNT`, `SECURITY_QUESTION_POOL`, etc.)
- **`lambda` for tiny callbacks**: acceptable for one-liner key functions, `sorted(key=...)`, `filter()`, or simple `Callable` arguments — **not** for multi-line logic (extract a named function instead).
- **Generics for reusable algorithms**: when a helper operates on a type parameter, use **PEP 695** syntax (Python 3.12+):
  ```python
  def first_or_none[T](items: Sequence[T], predicate: Callable[[T], bool]) -> T | None:
      return next((item for item in items if predicate(item)), None)
  ```
  Avoid over-engineering — only when the same logic applies to multiple types in the codebase.

### 1.4 Import Order

```python
# 1. Standard library
from __future__ import annotations

from datetime import datetime, timezone

# 2. Third-party
from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

# 3. Local — core
from core.config import get_settings
from core.database import Base

# 4. Local — shared
from shared.enums import UserRole
from shared.mixins import TimestampMixin

# 5. Local — features
from features.student.model import Student
```

### 1.5 Model Conventions

- All models inherit from `Base` (imported from `core.database`).
- Use mixins (`CreatedAtMixin`, `TimestampMixin`) for timestamp columns.
- FK columns: `Mapped[int] = mapped_column(ForeignKey(...), nullable=False)`.
- Relationships: use `relationship()` with `back_populates` where bidirectional.
- Table names: lowercase, snake_case, plural (`students`, `attendance_records`).
- Unique constraints: define at column level or table level consistently.

### 1.6 Schema Conventions (Pydantic)

- Use **Pydantic v2** (`BaseModel` from `pydantic`).
- Request schemas: `FooCreate`, `FooUpdate`; read schemas: `FooRead` (e.g. `ProgramRead`, `StudentRead`). Legacy `FooResponse` names in `auth/schema.py` are kept as-is.
- Response models: use `model_config = ConfigDict(from_attributes=True)`.
- Never return ORM objects directly — serialize via response schema.
- Use `Annotated` with `Field()` for validation rules.
- **Field bounds come from the slice's `constants.py`**, never inline literals. Reuse the shared
  value if one exists (`NAME_MIN_LENGTH`, `NAME_MAX_LENGTH` in `features/admin/constants.py`;
  `MAX_PAGE_SIZE`, `SEARCH_MAX_LENGTH` in `shared/pagination.py`) instead of redeclaring it.
- **Input normalization is a `field_validator`**, not service logic: e.g. `ProgramCreate.code`
  strips whitespace and upper-cases, so the service compares one canonical form.
- **`FooUpdate` lists only the fields the contract's PATCH body accepts.** Immutable identity
  fields (`Program.code`, `Program.total_years`) are absent, not `Optional[...]`-ed.
- **Derived aggregates live on the read schema, defaulting to `0`** — `course_count`,
  `year_level_count`, `terms_count`, `enrolled_count`, `scan_count`. They are computed per
  request and are never model columns (see §1.9).
- **Nested reads get a `FooDetail(FooRead)`** that adds the child collection, e.g.
  `ProgramDetail.year_levels: list[YearLevelRead]`. A create response may reuse `FooRead`
  with the aggregates at their `0` default — correct for a brand-new row, and one model
  instead of two.

#### Exception Hierarchy Design (all feature `exceptions.py`)

Standard 3-tier pattern used by all 13 feature exception modules:

```python
class FeatureException(AppException):              # umbrella
    pass

class FeatureDomainException(FeatureException, DomainException):  # 422 base
    pass

class ConcreteNotFound(FeatureDomainException):     # 404
    status_code = 404
    code = "feature_not_found"
    def __init__(self, id: int): super().__init__(f"Feature {id} not found")

class ConcreteConflict(FeatureDomainException):     # 409
    status_code = 409
    code = "feature_conflict"
    def __init__(self, detail: str): super().__init__(detail)
```

- **Codes come from `api-contracts.md`** — never invent new ones
- 404 may fold ID into message; 409 reuses existing class names where contract overlaps (`EmailAlreadyExists`)
- **A contract enforced identically by several slices lives in `shared/exceptions.py`** — e.g.
  `PdfExportUnavailableException` keeps the message/code/field for the analytics, system, and
  professor-report exports in one place. Feature-local `exceptions.py` modules stay the default.

### 1.7 Service Conventions

- **CRUD slices under `/admin/*` are classes.** A slice whose job is create/read/update/archive
  for one or two models (`program`, `course`, student-admin, professor-admin) implements
  `features/<slice>/service.py` as `class <Feature>Service`, whose `__init__` takes the
  request `AsyncSession` and builds one `BaseCRUD` handle per model it touches. The router
  never constructs it: `api/deps.py` holds `_get_<feature>_service` plus the annotated
  `Annotated[<Feature>Service, Depends(_get_<feature>_service)]` alias
  (`<Feature>ServiceDep`), which receives `_get_db`, so the transaction boundary is unchanged.
  This is a standing rule, not a per-slice re-argument — see ADR-055 and ADR-058 in
  [decision-log.md](../project/decision-log.md).
- **A slice service is a `class <Feature>Service`.** All 15 `features/*/service.py` modules are
  classes; there is no module-level-function service module in the tree. Whether a class
  *earns* its place is the separate question below — the form is uniform, the justification
  varies per slice.
- **The class name carries the noun, so methods do not repeat it.** `create`, `get`, `list`,
  `archive`, `refresh_risk` — not `create_program`. Sub-resources extend the class:
  `list_years`, `create_year`.
- **Arguments after `self` are keyword-only**, and payloads arrive as the Create schema rather
  than as loose scalars.
- **Every list returns `PaginatedResponse[T]`** with an explicit `total` count and `page`/`size`
  bounds from `shared/pagination.py`. `BaseCRUD.list()` has its own `limit=50` default and is
  for internal lookups — do not return it from a list endpoint.
- **Page fetching goes through `shared/pagination.paginate_scalars`**, which returns
  `(rows, total)` from one complete, ordered, single-entity select. Do not hand-roll a
  `count(*) FROM (subquery)` plus `offset`/`limit`; the helper deliberately does not clamp
  `page`/`size`, so services that accept paging from outside FastAPI `Query` bounds call
  `normalize_paging` first. Complex joins or grouped queries with custom count semantics keep
  their explicit count + `execute`; adopt the helper only where the count and rows are
  demonstrably the same statement.
- **Optional filters go through `shared/query.apply_if(stmt, value, build)`**, which skips
  building a criterion for a `None` value; a bare `>=` comparison rejects `None` at
  construction time. Wrap multi-column search in `ilike_search(stmt, term, *columns)` /
  `ilike_any(term, *columns)` rather than re-writing `f"%{...}%"`, and trim the term at the
  call site — the helpers use it verbatim.
- **Timezone and day-bound coercion use `shared/datetimes`**: `ensure_aware` attaches UTC to
  naive comparison values, and `end_of_day` widens a midnight `date_to` bound to
  `23:59:59.999999` while leaving explicit instants untouched.
- **Return read schemas.** `model_validate` cannot see derived aggregates, so a response
  carrying counts or collections is built as `ProgramRead(**self._read_fields(row))`.
- **Sensitive mutations call `shared/audit.record_audit(...)`** in the caller's transaction, so
  the audit row rolls back with the change it describes.
- A service class must hold no state across requests; its `__init__` may only build
  per-request handles. Services call `BaseCRUD` for database operations.
- **Relationship access in async must be explicit.** `Program.year_levels` declares no
  `lazy=`, so reading `program.year_levels` after a query raises `MissingGreenlet`. Either
  pass `selectinload(Program.year_levels)` (or `joinedload`) in the query, or issue a second
  explicit query for the children — never read the attribute implicitly. Prefer the second
  query when the same children are also needed per row in `list`, so both paths share one
  helper.
- Business logic lives in services, not routers.
- **Services raise domain exceptions** from their `exceptions.py` — never `HTTPException`,
  never a raw `ValueError`. Only `AppException` subclasses reach the client's
  `{detail: {code, message}}` envelope (`DomainException` → 422, `DatabaseException` → 409).
  `HTTPException` is reserved for the auth layer in `api/deps.py`, which builds it through the
  `shared/dependencies.py` envelope helper.
- Transactions: flush within service methods; commit managed by the router/dependency.

#### Service Form Decision Tree (ADR-055/058/059/070)

| Slice                                                                            | Form                        | Why the class earns its place                                                                                               |
| -------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Admin CRUD (`/admin/*`: program, course, student-admin, professor-admin)           | **Class** (`FeatureService`) | Composes multiple `BaseCRUD` handles; per-request injection via `<Feature>ServiceDep` (ADR-058)                             |
| `admin`                                                                         | **Class** (`AdminService`)    | Composes 3 `BaseCRUD` handles (`User`, `Student`, `Professor`); accepted cost — ADR-055                  |
| `dashboard`                                                                       | **Class** (`DashboardService`) | Injects 5 sibling services (`student`, `attendance`, `session`, `analytics`, `reports`) — it aggregates features it does not own |
| `excuse`                                                                          | **Class** (`ExcuseService`)   | Composes 2 `BaseCRUD` handles (`ExcuseRequest`, `Attendance`)                                                               |
| `session`, `face_enrollment`, `auth`                                              | **Class**                    | Holds `Session` + `Settings` read by every method (ADR-059); `AuthService` also composes CRUDs + a rate limiter             |
| `system`, `attendance`                                                            | **Class**                    | Holds `Session` + `Settings` — the same shape as ADR-059's case                                                            |
| `analytics`, `reports`, `course_professor`                                        | **Class**                    | A cohesive operation set with private helper clusters; injected through the same seam (ADR-070)                             |

**Rule of thumb** (ADR-070): a class earns its place when `__init__` composes multiple
per-request handles (CRUD, settings, limiters) that every method uses — **or** when the service
exposes a cohesive operation set that would otherwise scatter across module-level functions and
lose the `*ServiceDep` seam. Composing handles is sufficient, not necessary. What does *not*
justify a class is a thin wrapper with nothing to compose and no meaningful seam; nothing in the
tree is one.

Everything not in the table is a **shared helper**, not a slice service —
`shared/csv_import.py` is module-level functions on purpose, has nothing to compose and needs no
seam, and is imported by three service modules and one admin router rather than injected.

### 1.8 Router Conventions

- **One `APIRouter` per (feature, mount point).** A router's prefix is its full
  contract path and is baked into the `APIRouter(...)`; `api/router.py` passes no
  `prefix=` argument. A feature whose endpoints span two prefixes declares a
  second `APIRouter` in its own module (e.g. `features/student/admin_router.py`
  at `/admin/students`, alongside `features/student/router.py` at `/student`).
  Several routers may share one mount point — `professor` and `session` both
  prefix `/professor`, `student` and `attendance` both prefix `/student` — so
  their inner paths must not collide. Never mount the same `APIRouter` twice:
  paths inside are relative to its prefix, so mounting `student/router.py` at
  `/api/admin` would also expose `/api/admin/profile`.
- **Collection routes are declared `""`, never `"/"`.** `@router.get("")` registers
  `/admin/programs` exactly; `"/"` adds a trailing-slash redirect the contract
  does not have.
- **The admin CRUD route set** is `GET ""`, `POST ""`, `GET /{id}`, `PATCH /{id}`,
  `DELETE /{id}` — in that order in the module, each with a one-line `summary=`.
- **Every admin route carries its own role guard**: the shared `AdminUser` alias
  (`api/deps.py`, defined once as
  `Annotated[User, Depends(require_role(UserRole.ADMIN))]`). Name the parameter `_` when
  unused, or `user`/`actor` when the handler needs the actor id. `super_admin` passes
  automatically (`_role_matches` treats it as a superset of `admin`), so routes never need
  to name both roles.
- **Pagination is declared per route, not via a dependency**, so the bounds are visible
  in the OpenAPI schema: `page: int = Query(default=DEFAULT_PAGE, ge=1)` and
  `size: int = Query(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE)`, with the
  constants coming from `shared/pagination.py`.
- **A list endpoint may add one optional filter the contract omits** — e.g. `?search=`
  (`ilike` across the human-readable columns) for a wireframe search box. It must stay
  optional, default to `None`, be length-capped by `SEARCH_MAX_LENGTH`, and be recorded
  in [api-contracts.md](../architecture/api-contracts.md) so the contract stays the
  source of truth. Adding a _required_ undocumented parameter is not allowed.
- **204 responses declare `status_code=status.HTTP_204_NO_CONTENT` and return `None`** —
  never a body, and never a status code the contract does not document.
- Mount all feature routers in `api/router.py`.
- Dependencies: `DbSession` for the session (`Annotated[AsyncSession, Depends(_get_db, scope="function")]`; there is no public `get_db`), `AdminUser` for
  admin routes (or `require_role(*UserRole)` for other roles), `<Feature>ServiceDep` for
  a class-based service.
- Use `response_model` on endpoint decorators (`PaginatedResponse[FooRead]` for lists).
- Paginated responses: `{items, total, page, size}`.

#### Mount Point Rules (ADR-057)

- **One `APIRouter` per (feature, mount point)** — prefix baked in `APIRouter(prefix="/admin/programs")`; `api/router.py` uses **no `prefix=`**
- **Shared mount points**: multiple routers → same prefix (`professor` + `session` → `/professor`; `student` + `attendance` → `/student`) — inner paths must not collide
- **Second router module** when a feature spans two prefixes: `admin_router.py`, `offering_router.py` — **never mount the same router twice**
- **Collection routes**: `@router.get("")` not `"/"` (avoids trailing-slash redirect)
- **Admin CRUD route order**: `GET ""`, `POST ""`, `GET /{id}`, `PATCH /{id}`, `DELETE /{id}` each with `summary=`

### 1.9 Admin CRUD Slice Template

A CRUD slice under `/api/admin/*` is exactly these files, beside the `model.py` that
already exists. `features/program/` is the reference implementation.

```
features/program/
  model.py         # already exists — Phase 3 adds NO migrations
  constants.py     # field bounds + re-used pagination bounds
  exceptions.py    # <Slice>Exception / <Slice>DomainException + concrete codes
  schema.py        # FooCreate, FooRead, FooUpdate (+ FooDetail when nested)
  service.py       # class FooService
  router.py        # APIRouter(prefix="/admin/<things>")
```

**`exceptions.py`** — one umbrella extending `AppException`, one `<Slice>DomainException`
extending it plus `DomainException` (422), then one class per documented code carrying
`status_code` and `code`, mirroring the shape in `features/admin/exceptions.py`. Codes come
from the contract (`409 program_code_exists`, `404 year_level_not_found`, …) and are never
invented. A 409 duplicates an existing class name (`EmailAlreadyExists`,
`OverlappingAssignmentException`); a 404 class may take the id and fold it into the message.

**`constants.py`** — the slice's own field bounds (`CODE_MAX_LENGTH` mirroring the column
`String(20)`, `TOTAL_YEARS_MAX`…); a bound that is not specific to the slice is imported
rather than restated. The list-query bounds live in `shared/pagination.py`:

```python
from shared.pagination import (
    DEFAULT_PAGE,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    SEARCH_MAX_LENGTH,
)
```

`NAME_MIN_LENGTH` / `NAME_MAX_LENGTH` still come from `features/admin/constants.py`, which
re-exports the four `shared.pagination` names so the existing admin routes are unaffected.
That re-export is the temporary shape: if a third slice needs the name bounds, they get
their own `shared/constants.py` rather than a growing feature-to-feature import.

**`service.py` + `api/deps.py`** — see §1.7. `api/deps.py` is the only file outside the
slice folder that changes, and only additively:

```python
async def _get_program_service(
    session: DbSession,
) -> ProgramService:
    return ProgramService(session)


ProgramServiceDep = Annotated[ProgramService, Depends(_get_program_service)]
```

**Derived aggregates are computed per request, in Python, one query per parent.** This is
an accepted N+1 at Phase 3 volumes (ADR-057 "Deferred"); do not build a grouped-JSONB
aggregate query or a materialised view yet, and never add the count as a column.

```python
terms_count = sum(len(yl.term_structure.get("terms") or []) for yl in program.year_levels)
```

Two traps this shape hides:

- `term_structure` is `{"terms": [{"code", "label"}]}`, so a bare `len(term_structure)`
  returns `1` per year level. Always read the `"terms"` key.
- `course_count` has **no** `courses.program_id` to count — D44 moved program FKs to
  `course_offerings`, so it is `COUNT(DISTINCT course_offerings.course_id)` restricted to
  the program (and to `is_active` offerings). There is no other path.

**Archive vs hard delete** — which route a slice gets is decided by the contract, not by
pattern-matching the other slices:

| Slice                                     | Soft archive                                        | Hard delete                                                        |
| ----------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| programs, year levels, courses, offerings | `DELETE /{id}` → `is_active = False`                | none                                                               |
| students, professors                      | `PATCH /{id}` with `is_active` (archive/reactivate) | `DELETE /{id}/archive`, archived rows only, plus a has-records 409 |

- A soft archive touches **only its own row**. `DELETE /admin/programs/{id}` sets
  `programs.is_active = False` and nothing else: `year_levels` has no `is_active` column
  and `courses` is a decoupled template, so there is nothing to cascade to. Do not invent
  a cascade, and do not re-activate archived offerings as a side effect.
- Reactivation is the same `PATCH` with `is_active: true`; slices that have no `DELETE
/{id}` reach `archive()`/`reactivate()` from the PATCH handler.
- The hard delete needs **two** guards, not one: `is_active = False` (else
  `409 not_archived`) _and_ a child-row check (`409 student_has_records` /
  `professor_has_records`), because `enrollments`, `attendance_records` and
  `excuse_requests` reference `students.id` with `ondelete="RESTRICT"` (and `sessions`
  references `professors.id`). The FKs stay RESTRICT as the last line of defence — never
  relax them to CASCADE to make the delete succeed.
- A slice that documents no delete route gets none. Adding `DELETE /{id}` "to match the
  pattern" creates an undocumented surface.

**A slice is not mounted when it is written.** `api/router.py` is edited once,
by the session that owns the whole mount list (the mount session). Until then, verify a new router
by importing it and reading `router.routes`, and never add an `include_router` call in the
slice's own session.

#### Dependency Injection Patterns

- **Service deps** in `api/deps.py`:
  ```python
  async def _get_program_service(
      session: DbSession,
  ) -> ProgramService:
      return ProgramService(session)

  ProgramServiceDep = Annotated[ProgramService, Depends(_get_program_service)]
  ```
- **Settings injection**:
  - Admin CRUD services: **not injected** (don't need settings)
  - `AuthService`, `FaceEnrollmentService`, `SessionService`, `SystemService`, `AttendanceService`:
    `Settings` via `__init__(session, settings: Settings | None = None)` with `settings or get_settings()`
- **Transaction boundary**: single `commit()` in `_get_db`, function-scoped so it runs before the response is sent (ADR-098); services only `flush()`, except durable bookkeeping that must survive a failed caller's rollback (lockout ADR-064, attendance attempt counters ADR-093, failed-backup rows/audit ADR-100).

### 1.10 Docstrings

Docstrings explain **why** a module, function, or non-obvious operation exists. They are not a
restatement of the signature, the parameter types, or the code immediately below them.

- **Write for the next maintainer.** Name the business rule, invariant, or architectural
  constraint that is invisible from the body. `"""Return active offerings for the term."""`
  adds nothing; explaining that a review-band face match keeps its computed *present*/*late*
  status while still entering the admin queue prevents a regression.
- **Prefer concise prose.** Two or three sentences is usually enough. A short paragraph beats
  a bulleted parameter list.
- **Cross-reference deliberately.** Cite the decision that explains the shape (`D27`, `D93`)
  and the ADR when the choice is architectural (`ADR-092`). References must resolve: the
  [decision log](../project/decision-log.md) defines D1–D83 and D95–D96, while numbers such as
  D93/D94 are established in the architecture/testing docs and the code — never invent a
  number the repository does not already use.
- **Module docstrings are required for service modules.** Every `features/*/service.py` states
  what the module owns and any relationship a reader cannot infer from the imports. Frontend
  `service.ts` modules keep the equivalent header comment. Do not replace a useful existing
  comment with a generic one.
- **Document public methods when behavior is non-obvious.** Document the significant side
  effect (an email dispatched last, an audit row written in the caller's transaction), the
  business rule (a counter committed in its own transaction so it survives a request
  rollback), or the constraint (a rate limiter reset on resend). A CRUD `create()` that
  simply inserts does not need a docstring.
- **Docstrings go above `from __future__ import annotations`.** That is the existing shape in
  `features/dashboard/service.py` and `features/system/service.py`; Ruff does not enforce it,
  so match the house style.

**Explicitly not required:**

- Google-style (`Args:` / `Returns:` / `Raises:`) or NumPy-style sections. This project uses
  neither.
- A docstring on every function, class, or module. Undocumented trivial code is fine.
- Documentation that repeats the code (`"""Set is_active to False."""` above
  `self.is_active = False`).
- A documentation framework, generator, or lint rule. Ruff's selected rules do not include
  `D`; docstrings stay a review convention.

---

## 2. TypeScript / Svelte 5 (Frontend)

### 2.1 Runes Mode (Required)

Svelte 5 runes are **forced on** via `vite.config.ts`. Write all reactive code using runes:

```svelte
<!-- CORRECT: Runes mode -->
<script lang="ts">
  let count = $state(0);
  let doubled = $derived(count * 2);

  function increment() {
    count++;
  }
</script>

<!-- WRONG: Legacy reactive declarations -->
<script lang="ts">
  let count = 0;          // <-- legacy, will not compile in runes mode
  $: doubled = count * 2; // <-- legacy
</script>
```

### 2.2 Rune Reference

| Rune        | Purpose           | Example                                   |
| ----------- | ----------------- | ----------------------------------------- |
| `$state`    | Reactive variable | `let name = $state('')`                   |
| `$derived`  | Computed value    | `let full = $derived(first + ' ' + last)` |
| `$effect`   | Side effect       | `$effect(() => { ... })`                  |
| `$props`    | Component props   | `let { title, onAction } = $props()`      |
| `$bindable` | Two-way binding   | `let { value = $bindable() } = $props()`  |
| `$inspect`  | Debug logging     | `$inspect(count)`                         |

### 2.3 TypeScript Conventions

- **Strict mode** enabled (`tsconfig.json`).
- Use `interface` for object shapes, `type` for unions/intersections.
- Prefix component props interfaces with the component name: `SessionCardProps`.
- **Shared constants are `as const` objects plus a derived union, never `enum`.** There is no
  `export enum` in `frontend/src`; `lib/shared/constants/roles.ts:3-10` is the reference shape:
  ```ts
  export const Roles = {
    SUPER_ADMIN: 'super_admin' as const,
    ADMIN: 'admin' as const,
    PROFESSOR: 'professor' as const,
    STUDENT: 'student' as const,
  };

  export type UserRole = keyof typeof Roles;
  ```
  A string-literal union keeps the values assignable to the backend's `StrEnum` members and
  avoids the nominal typing an `enum` introduces. Python side, use `StrEnum` in
  `shared/enums.py`.
- Zod schemas for API request/response validation (live in the feature's `schema.ts`).

### 2.4 Svelte Component Conventions

- One component per file, PascalCase filename: `Step1SessionEntry.svelte`.
- `<script lang="ts">` always.
- Props via `$props()` rune.
- Events: use callback props (`onAction`), not `createEventDispatcher`.
- Slots: use `{@render children()}` (Svelte 5 snippet API), not `<slot>`.
- **CSS ownership:** scoped by default. `src/lib/shared/theme.css` owns the shared primitives —
  the `.btn` family (`.btn-primary`/`.btn-secondary`/`.btn-danger`/`.btn-success`/`.btn-ghost`),
  the compact `.btn-sm` modifier, `.form-input`, and `.error-banner`. Do not redeclare those
  on a page, and do not reintroduce retired aliases such as `.btn-small` — use `.btn-sm`.
  - Page-local CSS is for layout, spacing, and genuinely unique visual treatments (the scan
    progress ring, the map container). A context variant is allowed only when it is
    documented next to the page rule, e.g. the auth input sizing or the professor compact
    ghost button.
  - `:global()` is for reaching a child component's internals (a dialog rendered outside the
    page's scoped tree), not for bypassing the shared control styles.
- Placement: cross-feature UI in `src/lib/components/`, reusable domain UI in `features/<slice>/components/`, and **page-only** steps/dialogs in a route-local `components/` dir beside the page (`src/routes/student/scan/components/`, `src/routes/professor/excuse-requests/components/` — ADR-096). A page that grows past one screen keeps orchestration (state machine, requests, timers, URL sync, the window-level Escape handler) and passes callbacks down; it does not accumulate markup for its steps.

### 2.5 File Organization (Feature Slices)

Each feature under `src/lib/features/<name>/`. **The file set is per-slice, not a
template** — scaffold only what the slice needs, since an unused `schema.ts` is dead weight:

```
features/
  student/
    store.svelte.ts      # Reactive state ($state object store)
    face.svelte.ts       # Face-enrollment state, kept separate per concern
    service.ts           # API communication
    components/          # UI components
      StudentCard.svelte
      StudentList.svelte
  auth/
    service.ts           # + tokens.ts, errors.ts, security.ts
    store.svelte.ts
    mock.ts
  notifications/
    poll.ts              # nothing else — polling is all it does
```

Measured across the 12 top-level slices: `service.ts` is present in 11/12
(`notifications` is `poll.ts` only); `store.svelte.ts` 4/12; `mock.ts` 5/12;
`components/` 3/12; `schema.ts` **1/12**. `attendance` and `session` have only `service.ts` as
source; `sync` adds only `outbox.svelte.ts`. So "which files does a feature slice have" is
answered per feature, not from a checklist.

Filenames are **unprefixed** — the directory already namespaces the slice, so it is
`store.svelte.ts`, `service.ts`, `schema.ts`, never `studentService.ts`.

### 2.6 Import Paths

- Use `$lib` alias for shared code: `import { get } from '$lib/api/client'`.
- Feature imports: `import { StudentCard } from '$lib/features/student/components'`.
- Never use relative paths going more than two levels up.

#### 2.6.1 Endpoint mocks

- Endpoint mocks are named handlers in `src/lib/api/endpoints.mock.ts`, never
  inline closures in `src/lib/api/endpoints.ts`. Each `EndpointDef.mock` points
  at its handler (`mock: mockSessionQR`); handlers are typed as
  `NonNullable<(typeof defs.XEndpoint)['mock']>` and the mock module imports
  the definitions with `import type`, so the runtime graph stays acyclic.
- `client.ts` remains the sole reader of `PUBLIC_MOCK_MODE`; do not add a
  second gate or a per-service `USE_MOCK`.

### 2.7 Shared Utilities

Five concerns have exactly one implementation under `src/lib/shared/utils/`. Do not
re-introduce a local copy at a call site.

| Utility       | Export                                                                                | Use for                                                         |
| ------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `file.ts`     | `downloadTextFile(text, filename, mimeType?)`, `downloadBlob(blob, filename)`         | Browser download of generated text/CSV/JSON or a fetched binary |
| `debounce.ts` | `debounce(fn, delay?)`, `SEARCH_DEBOUNCE_MS`                                          | Live-search inputs; the returned callable has `.cancel()`       |
| `errors.ts`   | `describeError(error, fallback)`                                                      | Turning an unknown thrown value into a user-facing message      |
| `format.ts`   | `formatLocalDateTime(value)`, `formatLocalDateTime(value, { date, time, separator })` | Any date/time rendering                                         |
| `schedule.ts` | `meetsOn`, `meetingStatusAt`, `anchorClock`/`clockAt`, `zonedClock`, `formatInZone`   | Institution wall-clock schedule math and zone-formatted instants |

- **Downloads** go through `file.ts` so the anchor/object-URL lifecycle and cleanup are
  identical everywhere. The object URL is revoked 60 s after a successful click
  (`OBJECT_URL_REVOKE_DELAY_MS`, Safari-safe) and immediately if the click never happened.
  Default MIME is `text/csv;charset=utf-8`; pass an explicit type for JSON/other formats.
- **Search debounce** defaults to `SEARCH_DEBOUNCE_MS` (300 ms). In a `$effect`, return
  `() => debounced.cancel()` as the cleanup; in `onDestroy`, call `.cancel()`.
- **`describeError` is the generic fallback**, not a replacement for code-aware copy.
  `shared/utils/deleteErrors.ts` (`friendlyActionError`/`friendlyDeleteError`) and
  `features/auth/errors.ts` (`toAuthMessage`) still map stable backend codes to curated
  strings first; `features/liveness/errors.ts` still owns scan/GPS/map copy.
- **`formatLocalDateTime(value)`** keeps the legacy machine format `YYYY-MM-DD HH:MM:SS`
  (admin tables, scan/history timestamps). Pass the options form for locale-aware
  rendering; `date: {}` reproduces a bare `toLocaleDateString()`. Do not inline
  `toLocaleDateString`/`toLocaleTimeString` in a page.
- **Institution schedule math goes through `schedule.ts`.** Timetable class times are
  wall-clock values in `INSTITUTION_TIMEZONE`, not instants. Resolve the institution's "today" and
  meeting status with `zonedClock`/`meetsOn`/`meetingStatusAt`; anchor live labels with
  `anchorClock` + `clockAt` using the server's `current_time` and `performance.now()`,
  never `new Date().getDay()`/`getHours()`. `formatWallClock` renders the naive class
  times; `formatInZone` renders an aware instant in the server's zone.

### 2.8 Shared List Controls and Request Races

- **Pagination:** `Pagination.svelte` is the one pager. Use `variant="full"` for
  analytics, attendance, history, and excuse tables; use `variant="compact"` for the
  archive pages. Pass `spacing={false}` when the parent already owns the surrounding
  padding (for example a table footer). Do not re-add a local pager.
- **Filter rail:** `FilterRail.svelte` is presentational — the parent owns filter
  values, course search, advanced-open state, and fetching. Entity-specific controls
  go through the `scope` and `advanced` snippets. Preset ids/labels and
  `presetDateRange()` live in `filter-rail.ts`; use them instead of re-implementing
  date math. The admin analytics page and `AttendanceSnapshot.svelte` are the two
  consumers.
- **Archive roster:** `ArchiveRosterPage.svelte` + `archive-roster.ts` back both
  `/admin/students/archive` and `/admin/professors/archive`. Route files are thin
  wrappers that pass a typed `ArchiveRosterConfig<T>` and the store's roster state.
- **Request races:** overlapping list loads use `createRequestTokenGuard()` from
  `$lib/shared/requestToken`. Call `begin()` before the request, ignore writes when
  `!isCurrent(token)`, and clear `loading` only for the newest token. This complements
  per-search `AbortController` cancellation — abort covers cancellable searches,
  tokens cover focus/entity refreshes that cannot be aborted.
- **Filterable lists must guard against stale responses.** Any surface whose filter change
  triggers a list load must ensure an older response cannot overwrite a newer one, and must
  clear `loading`/`error` only for the request that is still current.
  - **Store-owned list loads** (admin students/professors/programs, professor courses) use
    `createRequestTokenGuard()`: call `begin()` before the request and ignore writes when
    `!isCurrent(token)`.
  - **Page-owned loads** (admin attendance review, professor attendance/history/reports,
    excuse requests) use a monotonically incremented `loadToken` in `$state`, captured before
    the request and compared after it — see `src/routes/admin/attendance/+page.svelte`. This
    is the same rule expressed in the page's reactive lifecycle; do not add another helper.
  - `AbortController` covers cancellation, not stale-response ordering, so the two are not
    interchangeable.

### 2.9 Page Component Decomposition

A `+page.svelte` that exceeds any of these approximate thresholds is a decomposition candidate:

- **500 lines** of markup + script + style.
- **Three major responsibilities** (for example filters + data fetching + several modal
  workflows).
- **15 `$state` declarations** at the top level.

These are review triggers, not rigid limits. A 520-line page with one cohesive table is not
automatically wrong; a 350-line page juggling three independent workflows is. The decision is
about ownership, not line count.

When extracting, prefer route-local `components/` (ADR-096) and prioritise:

- **Clear responsibility boundaries** — one step, dialog, or panel per component.
- **Reusable UI behavior** — a control used twice on the page belongs in
  `features/<slice>/components/` or `lib/components/`.
- **Predictable state ownership** — the page keeps the state machine, network calls, timers,
  URL sync, and the single window-level Escape handler; children take values and callbacks.
- **Testability** — a component with props and callbacks is testable without mounting the
  whole page.
- **Maintainability** — the extracted file has a name a reviewer can predict.

Do not extract a component solely to shrink a file. A component that forwards every prop and
renders one `<div>` adds indirection without a boundary.

### 2.10 Component Test Filenames

Svelte component tests use `<ComponentName>.svelte.test.ts`, co-located beside the component:

```text
Modal.svelte
Modal.svelte.test.ts
ClassroomMapPicker.svelte
ClassroomMapPicker.svelte.test.ts
```

- **Plain utilities keep `<util>.test.ts`** (`debounce.test.ts`, `filter-rail.test.ts`); the
  `.svelte` infix marks a test that mounts a component.
- **Route page tests use `<route>.page.test.ts`** — for example
  `src/routes/student/scan/scan.page.test.ts`. `+page.svelte.test.ts` is **not legal inside
  `src/routes/`**: SvelteKit reserves every `+`-prefixed filename and throws
  `Files prefixed with + are reserved` during `svelte-kit sync`, which would break
  `npm run check`. The `<route>.page.test.ts` form is the documented equivalent, not an
  inconsistency.
- **Do not rename a test silently.** A migration must preserve every assertion, and Vitest
  must still discover the file (default include `**/*.{test,spec}.?(c|m)[jt]s?(x)`).

### 2.11 Client-Load Convention

Pages load data through the feature service (`features/<slice>/service.ts`), not through
SvelteKit `+page.ts` load functions.

- **There are no `+page.ts` files in the tree.** A new one needs a concrete reason the service
  seam cannot satisfy. The page owns filter state and calls the service; the service owns the
  request, the mock branch, and the response mapping.
- **Why:** the same endpoint is often needed by a page, a store, and an export. A `+page.ts`
  loader duplicates that call path, and SvelteKit's server/client split makes the duplicate
  easy to miss. One service function gives one place to fix a contract change and one place
  for `PUBLIC_MOCK_MODE`.
- **SSR is not a requirement here.** The app is a real-API SPA behind the FastAPI backend;
  data is fetched after auth in the browser. A `+page.ts` would also have to forward auth
  headers and handle refresh, which `api/client.ts` already does.
- If a future route genuinely needs server-side data, document the reason in the PR and reuse
  the service function rather than re-implementing the request.

---

## 3. Naming Conventions

### 3.1 Backend

| Element         | Convention                                        | Example                                 |
| --------------- | ------------------------------------------------- | --------------------------------------- |
| Tables          | lowercase, snake_case, plural                     | `students`, `attendance_records`        |
| Columns         | snake_case                                        | `student_id`, `created_at`              |
| Models          | PascalCase                                        | `Student`, `Attendance`                    |
| Schemas         | PascalCase + suffix                               | `StudentCreate`, `SessionResponse`      |
| Services        | PascalCase + suffix (admin CRUD)                  | `ProgramService`                        |
| Service methods | snake_case, keyword-only after `self`, noun not repeated | `create()`, `get()`, `list()`         |
| Routers         | snake_case, prefix baked in                       | `student_router`, `session_router`      |
| Router modules  | snake_case, one per mount point                   | `admin_router.py`, `offering_router.py` |
| Service deps    | `<Feature>ServiceDep` in `api/deps.py`            | `ProgramServiceDep`                     |
| Exceptions      | `<Feature>Exception` / `<Feature>DomainException` | `ProgramCodeExistsException`            |
| Slice constants | UPPER_SNAKE in `<slice>/constants.py`             | `MAX_PAGE_SIZE`                         |
| Functions       | snake_case                                        | `get_student_by_id()`                   |
| Constants       | UPPER_SNAKE_CASE                                  | `FACE_MATCH_THRESHOLD`                  |
| Enums           | PascalCase class, UPPER_SNAKE values              | `UserRole.STUDENT`                      |
| Env vars        | UPPER_SNAKE_CASE                                  | `DATABASE_URL`, `HMAC_SECRET_KEY`       |

**Private helper prefixes.** Name a helper for the job it does, not for the noun it touches:

| Prefix            | Use for                                                                 | Existing example              |
| ----------------- | ----------------------------------------------------------------------- | ----------------------------- |
| `_get_*_or_404`   | Retrieve one row and raise the slice's not-found exception when absent  | `_get_offering_or_404`        |
| `_load_*`         | Batch-load a set of rows or a lookup map in one query                   | `_load_students`              |
| `_require_*`      | Enforce an invariant that may raise on violation                        | `_require_no_active_session`  |
| `_map_*`          | Pure transformation between data shapes (ORM → schema/dict, wire → display vocabulary) | *(none in `features/`; use for new pure shape changes)* |

- `_fetch_*` is not used in this tree. Prefer `_get_*_or_404` or `_load_*` so the failure and
  batching behavior are visible in the name.
- Do not use `_load_*` for a single-row lookup that raises — that is `_get_*_or_404`. Do not
  use it for a pure transformation — that is `_map_*`.
- `shared/base.py::BaseCRUD._map_filters` applies equality filters to a `Select`; it is a
  query helper, not a shape map, so it does not define the `_map_*` convention above.

### 3.2 Frontend

| Element          | Convention            | Example                           |
| ---------------- | --------------------- | --------------------------------- |
| Components       | PascalCase            | `SessionCard.svelte`              |
| Component files  | PascalCase.svelte     | `Step1SessionEntry.svelte`        |
| Stores           | one per slice, unprefixed          | `store.svelte.ts`                  |
| Services         | unprefixed                         | `service.ts`                       |
| Schemas          | unprefixed                         | `schema.ts`                        |
| Types/Interfaces | PascalCase            | `StudentProfile`, `SessionConfig` |
| Functions        | camelCase             | `formatDate()`                    |
| CSS classes      | kebab-case            | `scan-progress`, `status-badge`   |
| Routes           | lowercase, kebab-case | `/student/scan`                   |
| Env vars         | PUBLIC_ prefix        | `PUBLIC_API_URL`                  |

### 3.3 Slice, Route, and Settings Naming

Two asymmetries are intentional. Do not "fix" them with a directory rename as part of an
unrelated change.

- **`features/report` (singular) ↔ `/professor/reports` (plural) ↔ backend `features/reports`
  (plural).** The frontend slice is named for the domain concept it owns; the route is named
  for the page the user visits; the backend package is plural because it groups report
  resources. Renaming the frontend slice would touch the reports page, the professor
  attendance/history/session pages, the admin analytics/audit consumers, the report mock, and
  the tests for no behavioural gain. If a rename is ever justified, do it as an isolated
  mechanical commit with no logic changes and every import, test, and doc updated.
- **`features/settings` vs `features/admin/settings`.** These are different concerns, not
  duplicates. `features/settings/service.ts` is device-only display/behaviour preferences in
  `localStorage` (theme and push notification preferences) and never leaves the browser. Its
  `normalizePrefs` helper validates known keys on every read and write, so retired
  preferences (such as the removed email toggle) are dropped instead of being re-persisted.
  `features/admin/settings/service.ts` is the admin system-settings/backup surface backed by
  `app_settings` and `/admin/system/*`. The directory prefix is the disambiguator: a
  top-level `settings` slice is user-device state, while `admin/settings` is server
  configuration.
- **When adding a slice,** name it for the domain noun (`report`, `excuse`), not the route;
  when adding a route, use the user-facing plural where the contract already does. If the two
  disagree, record the mapping here rather than renaming.

The backend equivalent is the same rule: a feature package is named for the domain slice
(`features/reports`), and its routers bake the contract path, which may use a different
plurality.

---

## 4. Git & PR Conventions

### 4.1 Branch Naming

| Type     | Pattern                 | Example                     |
| -------- | ----------------------- | --------------------------- |
| Feature  | `feature/<short-name>`  | `feature/student-scan-flow` |
| Fix      | `fix/<short-name>`      | `fix/session-expiry-calc`   |
| Docs     | `docs/<short-name>`     | `docs/refactor`             |
| Refactor | `refactor/<short-name>` | `refactor/excuse-service`   |

### 4.2 Commit Messages

Format: `<type>(<scope>): <description>`

Types:

- `feat` — new feature
- `fix` — bug fix
- `docs` — documentation only
- `refactor` — code change that neither fixes a bug nor adds a feature
- `test` — adding or updating tests
- `chore` — maintenance (deps, CI, config)

Examples:

```
feat(session): add dual-timer active session view
fix(attendance): correct expiry calculation for late window
docs(api): update excuse endpoint contracts
refactor(program): extract term structure validation
```

Scope is optional but recommended: `auth`, `student`, `session`, `attendance`, `program`, `analytics`, `excuse`, `system`, `frontend`, `db`.

### 4.3 Pull Request Rules

- **One feature/fix per PR.** Keep PRs focused.
- PR title matches commit message style: `<type>(<scope>): <description>`.
- PR description must include:
  - What changed and why
  - Which decision IDs from the Decision Log are addressed (if applicable)
  - How to test manually
- No secrets, keys, or `.env` files in commits.
- All `npm run check` and `npm run test` must pass before merging (frontend changes).
- Branch off `main`; merge via PR review.
- Squash-merge preferred for clean history.

### 4.4 .gitignore Rules

- Never commit `.env` or `.env.*` (except `.env.example` and `.env.test`).
- Never commit `__pycache__/`, `.venv/`, `node_modules/`, `.svelte-kit/`.
- Backend-only artifacts — Python bytecode, `.venv/`, pytest/coverage output, and `backups/` — are ignored by `backend/.gitignore`.
- Env-file rules stay in the root `.gitignore`: `frontend/.env` is also a real file. A nested `.gitignore` takes precedence rather than merging, so duplicating them would mean two files that must stay byte-identical.

---

## 5. Testing Standards

### 5.1 Backend Tests

- **Framework:** pytest + pytest-asyncio (`backend/requirements.txt`); config in `backend/pytest.ini`.
- **Location:** `backend/src/tests/`.
- **Naming:** `test_<feature>_<scenario>.py`.
- **Fixtures:** use `conftest.py` for shared fixtures (test DB session, test client, factories).
- **Async tests:** `asyncio_mode = auto`, so no `@pytest.mark.asyncio` decorator is needed. The pre-existing sync tests that call `asyncio.run()` keep working untouched.
- **Test database:** in-memory SQLite by default; set `TEST_DATABASE_URL` to run the same suite against Postgres.
- **No coverage threshold is enforced.** `--cov` is deliberately absent from `pytest.ini`'s
  `addopts`, so nothing fails a drop in coverage. Treat coverage as a review signal, not a gate.

### 5.2 Frontend Tests

- **Framework:** Vitest 5 + @testing-library/svelte + jsdom; configured in `vite.config.ts`
  (`environment: 'jsdom'`, setup `src/test-setup.ts`, v8 coverage thresholds 20/16/15/23).
- **Type checking:** `npm run check` (svelte-check) must pass.
- **Unit/component tests:** `npm run test` (Vitest) must pass; run in watch mode with
  `npm run test:watch`.
- **Coverage:** `npm run test:coverage` (v8, lcov + text) — thresholds enforced in CI.
- **Location:** co-located `*.test.ts` next to source; shared helpers in `src/testing/`.
- **Imports:** explicit Vitest imports (`describe`, `it`, `expect`, `vi`); no `globals: true`.
- **Naming:** `<ComponentName>.svelte.test.ts` / `<util>.test.ts`; route pages use
  `<route>.page.test.ts` (§2.10).
- **Service tests are mandatory for new or changed services.** Every
  `features/<slice>/service.ts` that is added or materially changed in a PR gets a co-located
  `service.test.ts` (or `service.<concern>.test.ts` when one file would be unwieldy). Tests
  exercise meaningful behavior: request shaping, response mapping, client-side joins,
  empty/missing data, error propagation, and the `isMockMode()` branch. Do not add a test that
  only asserts a function exists or returns a non-null value.
- **Mock at the boundary, not the implementation.** Mock `$lib/api/client` (usually with
  `importOriginal` so `APIError` and `TEXT_EXPORTS` stay real) and the store/session
  dependencies. Do not render components to test a service, and do not rewrite a service to
  make it testable.
- **Reset module-level state.** A service with a cache or an in-memory fallback (the
  attendance session directory, the sync outbox) exposes a reset
  (`invalidateAttendanceDirectory()`), is cleared through its public API (draining/removing
  queue rows), or needs `vi.resetModules()` plus a dynamic import. A test that leaks state
  into the next case is a flake, not a pass.
- **Current coverage:** `features/admin/service.ts`, `features/attendance/service.ts`,
  `features/report/service.ts`, and `features/sync/service.ts` meet this rule today.
- **Backlog:** the remaining service modules predate this rule: `admin/analytics`,
  `admin/audit`, `admin/courses`, `admin/excuses`, `admin/liveness`, `admin/offerings`,
  `admin/programs`, `admin/settings`, `auth`, `excuse`, `liveness`, `professor`, `session`,
  `settings`, and `student`. They are tracked as backfill work; the rule applies immediately
  to new and changed services.
- **E2E (later):** Playwright for critical user flows.

### 5.3 Test Data

See [test-data.md](../testing/test-data.md) for seed specifications:

- 42 students at the `small` scale (`SCALE_COUNTS` in `src/tests/seed_data.py`), across cohorts sharing a GE course
- Professors including one effective-dated handover
- 6 weeks of historical attendance

> **Note:** the seed **does** create the programs and year levels it needs, get-or-create style
> (`seed_data.py:201,236-246`), so it is self-contained. It also seeds sessions, attendance,
> excuse requests, staged and promoted risk scores, and pending sync rows — see
> [test-data.md](../testing/test-data.md) for the per-scale row counts.

---

## 6. Environment Variables

### 6.1 Backend

All backend env vars are documented in [backend-setup.md](./backend-setup.md), [production-checklist.md §1](../deployment/production-checklist.md), and `backend/.env.example`.

Rules:

- Never hardcode secrets — always use env vars.
- `JWT_SECRET` required when `DEBUG=false` (validated in `config.py`).
- Face-embedding encryption requires a usable key when `DEBUG=false`: either the backward-compatible `FACE_EMBEDDING_ENCRYPTION_KEY` or a versioned `FACE_EMBEDDING_ENCRYPTION_KEYS` JSON keyring containing `FACE_EMBEDDING_ENCRYPTION_KEY_VERSION` (each base64 32-byte key is validated in `config.py`). Keep retained key versions available for database backup restores.
- `BACKUP_ENCRYPTION_KEY` must be `openssl rand -base64 32`.
- New env vars must be added to `.env.example` with comments.

### 6.2 Frontend

Only `PUBLIC_*` variables reach the browser. All others are server-side only.

```bash
PUBLIC_API_URL=http://localhost:8000   # optional — unset uses the browser origin; localhost outside the browser
PUBLIC_MOCK_MODE=true                  # optional — the one mock gate; default is the real API
```

`PUBLIC_API_URL` is read at build time and its origin is added to the CSP
`connect-src`; a cross-origin deployment must set it in the build environment,
not only at runtime. Adding a new third-party browser origin (font, captcha,
map tile, API) also requires a matching CSP directive in `vite.config.ts` —
see [security-model.md § Frontend Route Protection and HTTP Headers](../architecture/security-model.md#frontend-route-protection-and-http-headers).

---

## 7. Documentation Standards

- All new docs go in the appropriate `docs/` subdirectory.
- Cross-reference other docs with relative links: `[API Contracts](../architecture/api-contracts.md)`.
- Reference Decision Log IDs when citing decisions: `(D12)`.
- Wireframes use ASCII boxes, 700x520 canvas, conventions from §9 of the Refactor Plan.
- Screenshots in user guides use `[FIG: description]` placeholders.
- Every glossary term links to `docs/project/glossary.md`.

---

## 8. Type Safety

- **Do not introduce new `as any` assertions.** If TypeScript rejects an assignment, the type
  is usually telling you the contract is wrong — not that the assertion is missing.
- When the existing type is insufficient:
  1. Inspect the underlying definition (the API response type, the `EndpointDef`, the
     component prop interface).
  2. Extend or correct that definition at its source.
  3. Update the affected interfaces or contracts so every consumer sees the same shape.
  4. Preserve type safety across consumers — a fix that only silences the current call site
     has moved the bug.
- **Narrow, justified assertions are allowed** when the runtime guarantee is real and the type
  system cannot express it: a checked cast at a genuine serialization boundary, a `satisfies`
  check, or a discriminated-union narrowing. Add a comment naming the guarantee.
- **Never use `as any`** to bypass a failing check, silence a third-party type, or avoid
  extending an interface. If an assertion is genuinely the only way forward, explain why in
  the PR.
- Pre-existing `as any` assertions in `frontend/src/lib` predate this rule. They are not a
  licence to add more; clean one up only when you are already changing that code.
