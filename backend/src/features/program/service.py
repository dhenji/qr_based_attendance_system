"""Academic program and year-level structure.

Programs own year levels, and each year level carries a `term_structure` of
`{"terms": [...]}`; derived counts read that key rather than the dict length.
`course_count` counts distinct offered courses through `course_offerings`
(D44 moved the program FK there), not courses directly. Archiving flips
`is_active` only — there is nothing to cascade to.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.audit import record_audit
from shared.base import BaseCRUD
from shared.csv_import import (
    CsvColumn,
    CsvGroup,
    CsvRow,
    CsvSchema,
    parse_import_csv,
    strip_upper,
)
from shared.enums import AuditAction, AuditEntity
from shared.pagination import PaginatedResponse, paginate_scalars
from shared.query import apply_if, ilike_search

from features.admin.constants import NAME_MAX_LENGTH
from features.course.model import CourseOffering
from features.program.constants import (
    CODE_MAX_LENGTH,
    CODE_MIN_LENGTH,
    DESCRIPTION_MAX_LENGTH,
    TOTAL_YEARS_MAX,
    TOTAL_YEARS_MIN,
)
from features.program.exceptions import (
    ProgramCodeExistsException,
    ProgramHasOfferingsException,
    ProgramHasStudentsException,
    ProgramNotArchivedException,
    ProgramNotFoundException,
    YearLevelHasCoursesException,
    YearLevelNotFoundException,
    YearLevelNumberExistsException,
    YearLevelTermInUseException,
)
from features.program.model import Program, YearLevel
from features.program.schema import (
    ProgramCreate,
    ProgramDetail,
    ProgramImportError,
    ProgramImportResult,
    ProgramRead,
    ProgramUpdate,
    YearLevelCreate,
    YearLevelRead,
    YearLevelUpdate,
)
from features.student.model import Student

PROGRAM_CSV_COLUMNS: tuple[CsvColumn, ...] = (
    CsvColumn("code", normalize=strip_upper, required_reason="missing code"),
    CsvColumn("name"),
    CsvColumn("description"),
    CsvColumn("total_years", required_reason="missing total_years"),
)

PROGRAM_CSV_SCHEMA = CsvSchema(
    columns=PROGRAM_CSV_COLUMNS,
    subject="program",
    subject_column="code",
    subject_fallback="on line",
    checks=(
        CsvGroup(
            columns=("name",),
            reason="missing required field for {subject} {key}",
        ),
    ),
)


@dataclass(kw_only=True)
class _ProgramRow:
    line: int
    code: str
    name: str
    description: str | None
    total_years: str


def _to_program_row(raw: CsvRow) -> _ProgramRow:
    values: dict[str, str] = raw.values

    return _ProgramRow(
        line=raw.line,
        code=values["code"],
        name=values["name"],
        description=values["description"] or None,
        total_years=values["total_years"],
    )


def parse_program_csv(
    content: bytes,
) -> tuple[list[_ProgramRow], list[ProgramImportError]]:
    """Parse the program-import CSV upload.

    Returns (valid_rows, errors). Never raises on bad rows — every problem
    is reported as a ProgramImportError with its 1-based line number
    (header = 1). Codes are uppercased so duplicate detection agrees with
    single-create.
    """
    rows, errors = parse_import_csv(
        content,
        PROGRAM_CSV_SCHEMA,
        error=lambda line, reason: ProgramImportError(line=line, reason=reason),
    )

    return [_to_program_row(row) for row in rows], errors


def _validate_program_row(row: _ProgramRow) -> str | None:
    """Domain validation beyond presence. Returns the reason or None."""
    if not (CODE_MIN_LENGTH <= len(row.code) <= CODE_MAX_LENGTH):
        return (
            f"invalid code for program {row.code}: "
            f"must be {CODE_MIN_LENGTH}-{CODE_MAX_LENGTH} characters"
        )
    name = row.name.strip()
    if not (1 <= len(name) <= NAME_MAX_LENGTH):
        return f"invalid name for program {row.code}"
    if row.description is not None and len(row.description) > DESCRIPTION_MAX_LENGTH:
        return f"invalid description for program {row.code}"
    try:
        total_years = int(row.total_years.strip())
    except ValueError:
        return f"invalid total_years for program {row.code}"
    if not (TOTAL_YEARS_MIN <= total_years <= TOTAL_YEARS_MAX):
        return (
            f"invalid total_years for program {row.code}: "
            f"must be {TOTAL_YEARS_MIN}-{TOTAL_YEARS_MAX}"
        )
    return None


class ProgramService:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._programs: BaseCRUD[Program] = BaseCRUD(Program, session)
        self._years: BaseCRUD[YearLevel] = BaseCRUD(YearLevel, session)

    async def create(
        self, *, payload: ProgramCreate, actor_id: int | None = None
    ) -> ProgramRead:
        if await self._programs.get_by(code=payload.code) is not None:
            raise ProgramCodeExistsException(payload.code)

        program: Program = await self._programs.create(
            code=payload.code,
            name=payload.name,
            description=payload.description,
            total_years=payload.total_years,
        )

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.CREATE,
            entity_type=AuditEntity.PROGRAM,
            entity_id=program.id,
            new_value=self._program_snapshot(program),
        )

        return ProgramRead(**self._read_fields(program))

    async def import_roster(
        self, *, content: bytes, actor_id: int | None
    ) -> ProgramImportResult:
        """Create NEW program records from a CSV upload.

        Rows whose code already exists — in the database or earlier in the
        same file — are counted as duplicates, not errors. Year levels are
        not created here; they are added later on the program detail page,
        matching single-create semantics.
        """
        rows, errors = parse_program_csv(content)
        imported = 0
        duplicates = 0
        seen_codes: set[str] = set()

        for row in rows:
            if (
                row.code in seen_codes
                or await self._programs.get_by(code=row.code) is not None
            ):
                duplicates += 1
                seen_codes.add(row.code)
                continue

            seen_codes.add(row.code)
            reason = _validate_program_row(row)

            if reason is not None:
                errors.append(ProgramImportError(line=row.line, reason=reason))
                continue

            self._session.add(
                Program(
                    code=row.code,
                    name=row.name.strip(),
                    description=row.description.strip()
                    if row.description and row.description.strip()
                    else None,
                    total_years=int(row.total_years.strip()),
                )
            )
            imported += 1

        await self._session.flush()

        # One row for the upload rather than one per program, so a large
        # file cannot bury every other action in the trail.
        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.IMPORT,
            entity_type=AuditEntity.PROGRAM,
            entity_id=None,
            new_value={
                "imported": imported,
                "duplicates": duplicates,
                "errors": len(errors),
            },
        )

        errors.sort(key=lambda e: e.line)

        return ProgramImportResult(
            imported=imported, duplicates=duplicates, errors=errors
        )

    async def get(self, *, program_id: int) -> ProgramDetail:
        program: Program = await self._get_or_404(program_id)
        year_levels: Sequence[YearLevel] = await self._year_levels(program_id)

        return ProgramDetail(
            **self._read_fields(
                program,
                course_count=await self._course_count(program_id),
                year_level_count=len(year_levels),
                terms_count=self._terms_count(year_levels),
            ),
            year_levels=[
                YearLevelRead.model_validate(year_level) for year_level in year_levels
            ],
        )

    async def list(
        self,
        *,
        search: str | None,
        is_active: bool | None,
        page: int,
        size: int,
    ) -> PaginatedResponse[ProgramRead]:
        stmt: Select[tuple[Program]] = self._list_stmt(
            search=search, is_active=is_active
        )

        rows, total = await paginate_scalars(
            self._session,
            stmt.order_by(Program.id),
            page=page,
            size=size,
        )

        items: list[ProgramRead] = []

        for program in rows:
            items.append(ProgramRead(**await self._aggregates(program)))

        return PaginatedResponse[ProgramRead](
            items=items, total=total, page=page, size=size
        )

    @staticmethod
    def _list_stmt(
        *, search: str | None, is_active: bool | None
    ) -> Select[tuple[Program]]:
        stmt: Select[tuple[Program]] = select(Program)
        stmt = apply_if(stmt, is_active, lambda v: Program.is_active == v)

        if search:
            stmt = ilike_search(stmt, search.strip(), Program.code, Program.name)

        return stmt

    async def _aggregates(self, program: Program) -> dict[str, Any]:
        """Derived per-program counts, shaped for `**_read_fields`.

        One query per aggregate — an accepted N+1 at Phase 3 volumes
        (ADR-057 "Deferred"); never a grouped aggregate query or a column.
        """
        year_levels: Sequence[YearLevel] = await self._year_levels(program.id)

        return self._read_fields(
            program,
            course_count=await self._course_count(program.id),
            year_level_count=len(year_levels),
            terms_count=self._terms_count(year_levels),
        )

    async def update(
        self, *, program_id: int, payload: ProgramUpdate, actor_id: int | None = None
    ) -> ProgramRead:
        program: Program = await self._get_or_404(program_id)
        old_value = self._program_snapshot(program)

        for field, value in payload.model_dump(exclude_unset=True).items():
            setattr(program, field, value)

        await self._session.flush()
        # `updated_at` is a server-side `onupdate=func.now()` (TimestampMixin), so
        # the flush expires it. Reading it below would trigger a lazy load — a
        # synchronous SELECT in async context, which raises MissingGreenlet and
        # 500s the request. Reload explicitly so the read is a plain attribute hit.
        await self._session.refresh(program)

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.UPDATE,
            entity_type=AuditEntity.PROGRAM,
            entity_id=program.id,
            old_value=old_value,
            new_value=self._program_snapshot(program),
        )

        year_levels: Sequence[YearLevel] = await self._year_levels(program_id)

        return ProgramRead(
            **self._read_fields(
                program,
                course_count=await self._course_count(program_id),
                year_level_count=len(year_levels),
                terms_count=self._terms_count(year_levels),
            )
        )

    async def hard_delete(
        self, *, program_id: int, actor_id: int | None = None
    ) -> None:
        """Permanently delete an archived program with no offerings or students."""
        program: Program = await self._get_or_404(program_id)

        if program.is_active:
            raise ProgramNotArchivedException(program.id)

        offering_count: int = (
            await self._session.scalar(
                select(func.count())
                .select_from(CourseOffering)
                .where(CourseOffering.program_id == program_id)
            )
            or 0
        )

        if offering_count > 0:
            raise ProgramHasOfferingsException(program_id)

        student_count: int = (
            await self._session.scalar(
                select(func.count())
                .select_from(Student)
                .join(YearLevel, YearLevel.id == Student.year_level_id)
                .where(YearLevel.program_id == program_id)
            )
            or 0
        )

        if student_count > 0:
            raise ProgramHasStudentsException(program_id)

        # Snapshot before the delete: the instance is detached once flushed.
        old_value = self._program_snapshot(program)

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.DELETE,
            entity_type=AuditEntity.PROGRAM,
            entity_id=program.id,
            old_value=old_value,
        )

        # Year levels cascade (`delete-orphan` on Program.year_levels) — safe
        # now that both RESTRICT boundaries above are proven empty.
        await self._session.delete(program)
        await self._session.flush()

    async def list_years(
        self, *, program_id: int, page: int, size: int
    ) -> PaginatedResponse[YearLevelRead]:
        await self._get_or_404(program_id)

        stmt: Select[tuple[YearLevel]] = select(YearLevel).where(
            YearLevel.program_id == program_id
        )

        total: int = (
            await self._session.scalar(
                select(func.count()).select_from(stmt.subquery())
            )
            or 0
        )

        rows: Sequence[YearLevel] = (
            await self._session.scalars(
                stmt.order_by(YearLevel.year_number)
                .offset((page - 1) * size)
                .limit(size)
            )
        ).all()

        return PaginatedResponse[YearLevelRead](
            items=[YearLevelRead.model_validate(row) for row in rows],
            total=total,
            page=page,
            size=size,
        )

    async def create_year(
        self, *, program_id: int, payload: YearLevelCreate, actor_id: int | None = None
    ) -> YearLevelRead:
        """Create a year level under a program.

        The payload's `term_structure` is persisted as a plain dict so every
        reader can rely on the `{"terms": [...]}` shape; `sort_order` defaults
        to the year number when omitted. The parent is fetched first so an
        unknown program is a 404, not a foreign-key error.
        """
        await self._get_or_404(program_id)

        if (
            await self._years.get_by(
                program_id=program_id, year_number=payload.year_number
            )
            is not None
        ):
            raise YearLevelNumberExistsException(payload.year_number, program_id)

        year_level: YearLevel = await self._years.create(
            program_id=program_id,
            year_number=payload.year_number,
            label=payload.label,
            term_structure=payload.term_structure.model_dump(exclude_none=True),
            sort_order=(
                payload.sort_order
                if payload.sort_order is not None
                else payload.year_number
            ),
        )

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.CREATE,
            entity_type=AuditEntity.YEAR_LEVEL,
            entity_id=year_level.id,
            new_value=self._year_snapshot(year_level),
        )

        return YearLevelRead.model_validate(year_level)

    async def get_year(self, *, program_id: int, year_id: int) -> YearLevelRead:
        return YearLevelRead.model_validate(
            await self._get_year_or_404(program_id, year_id)
        )

    async def update_year(
        self,
        *,
        program_id: int,
        year_id: int,
        payload: YearLevelUpdate,
        actor_id: int | None = None,
    ) -> YearLevelRead:
        year_level: YearLevel = await self._get_year_or_404(program_id, year_id)
        old_value = self._year_snapshot(year_level)

        old_term_codes: set[str] = {
            str(term.get("code"))
            for term in ((year_level.term_structure or {}).get("terms") or [])
            if term.get("code") is not None
        }

        if "term_structure" in payload.model_fields_set:
            new_terms = []
            if payload.term_structure is not None:
                new_terms = payload.term_structure.terms
            new_term_codes = {str(term.code) for term in new_terms}
            removed_or_renamed = old_term_codes - new_term_codes

            if removed_or_renamed:
                referenced = await self._session.execute(
                    select(CourseOffering.semester, func.count())
                    .where(CourseOffering.year_level_id == year_id)
                    .group_by(CourseOffering.semester)
                )
                in_use_codes = {
                    str(semester)
                    for semester, count in referenced.all()
                    if count and str(semester) in removed_or_renamed
                }
                if in_use_codes:
                    raise YearLevelTermInUseException(year_id, sorted(in_use_codes))

        data = payload.model_dump(exclude_unset=True)
        # A term with no weeks must omit the key, not persist `weeks: null`
        # (the resolver treats absent and null the same, but an explicit null
        # would reach the admin UI as a bound input value).
        term_structure = data.get("term_structure")
        if isinstance(term_structure, dict):
            data["term_structure"] = payload.term_structure.model_dump(
                exclude_none=True
            )

        for field, value in data.items():
            setattr(year_level, field, value)

        await self._session.flush()

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.UPDATE,
            entity_type=AuditEntity.YEAR_LEVEL,
            entity_id=year_level.id,
            old_value=old_value,
            new_value=self._year_snapshot(year_level),
        )

        return YearLevelRead.model_validate(year_level)

    async def delete_year(
        self, *, program_id: int, year_id: int, actor_id: int | None = None
    ) -> None:
        year_level: YearLevel = await self._get_year_or_404(program_id, year_id)
        old_value = self._year_snapshot(year_level)

        offering_count: int = (
            await self._session.scalar(
                select(func.count())
                .select_from(CourseOffering)
                .where(CourseOffering.year_level_id == year_id)
            )
            or 0
        )

        if offering_count > 0:
            raise YearLevelHasCoursesException(year_id)

        await self._session.delete(year_level)
        await self._session.flush()

        await record_audit(
            self._session,
            actor_id=actor_id,
            action=AuditAction.DELETE,
            entity_type=AuditEntity.YEAR_LEVEL,
            entity_id=year_id,
            old_value=old_value,
        )

    async def _get_or_404(self, program_id: int) -> Program:
        program: Program | None = await self._programs.get(program_id)

        if program is None:
            raise ProgramNotFoundException(program_id)

        return program

    async def _get_year_or_404(self, program_id: int, year_id: int) -> YearLevel:
        await self._get_or_404(program_id)

        year_level: YearLevel | None = await self._years.get(year_id)

        if year_level is None or year_level.program_id != program_id:
            raise YearLevelNotFoundException(year_id, program_id)

        return year_level

    async def _year_levels(self, program_id: int) -> Sequence[YearLevel]:
        return (
            await self._session.scalars(
                select(YearLevel)
                .where(YearLevel.program_id == program_id)
                .order_by(YearLevel.year_number)
            )
        ).all()

    async def _course_count(self, program_id: int) -> int:
        stmt: Select[tuple[int]] = select(
            func.count(func.distinct(CourseOffering.course_id))
        ).where(
            CourseOffering.program_id == program_id, CourseOffering.is_active.is_(True)
        )

        return (await self._session.scalars(stmt)).one()

    @staticmethod
    def _terms_count(year_levels: Sequence[YearLevel]) -> int:
        return sum(
            len((year_level.term_structure or {}).get("terms") or [])
            for year_level in year_levels
        )

    @staticmethod
    def _program_snapshot(program: Program) -> dict[str, Any]:
        return {
            "code": program.code,
            "name": program.name,
            "description": program.description,
            "total_years": program.total_years,
            "is_active": program.is_active,
        }

    @staticmethod
    def _year_snapshot(year_level: YearLevel) -> dict[str, Any]:
        return {
            "program_id": year_level.program_id,
            "year_number": year_level.year_number,
            "label": year_level.label,
            "term_structure": year_level.term_structure,
            "sort_order": year_level.sort_order,
        }

    @staticmethod
    def _read_fields(
        program: Program,
        *,
        course_count: int = 0,
        year_level_count: int = 0,
        terms_count: int = 0,
    ) -> dict[str, Any]:
        return {
            "id": program.id,
            "code": program.code,
            "name": program.name,
            "description": program.description,
            "total_years": program.total_years,
            "is_active": program.is_active,
            "course_count": course_count,
            "year_level_count": year_level_count,
            "terms_count": terms_count,
            "created_at": program.created_at,
            "updated_at": program.updated_at,
        }
