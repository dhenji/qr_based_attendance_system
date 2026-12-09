"""The request database session must commit before the response is sent.

Issue #510: `POST /auth/change-password` bumps `users.token_version` and
returns a replacement pair. With FastAPI's default *request* scope, the
dependency's `commit()` ran after the response had already been sent, so the
SPA's very next request (`GET /auth/me`) read the old version and rejected the
fresh token. `api_client` cannot catch that: its override commits inline and
`ASGITransport` awaits the whole app.

These tests pin the invariant at three levels: the annotation, every route's
dependency graph, and the actual ASGI ordering.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.params import Depends as DependsParam

from api import deps
from main import app


class _FakeSession:
    """Records the two teardown calls `_get_db` makes."""

    def __init__(self) -> None:
        self.committed = False
        self.rolled_back = False

    async def commit(self) -> None:
        self.committed = True

    async def rollback(self) -> None:
        self.rolled_back = True


class _FakeDatabase:
    """Stands in for `core.database.database` so `_get_db` runs for real."""

    def __init__(self, session: _FakeSession) -> None:
        self._session = session

    @asynccontextmanager
    async def get_session(self) -> AsyncIterator[_FakeSession]:
        yield self._session


def _db_dependencies(dependant: Dependant) -> Iterator[Dependant]:
    """Every dependency in the tree that resolves to the real `_get_db`."""

    for sub_dependant in dependant.dependencies:
        if sub_dependant.call is deps._get_db:
            yield sub_dependant
        yield from _db_dependencies(sub_dependant)


def _api_routes(routes: Any) -> Iterator[Any]:
    """APIRoutes from `app.routes`, descending into lazily-included routers.

    FastAPI 0.141 keeps included routers as `_IncludedRouter` nodes instead of
    flattening them, so `app.routes` alone only shows the top-level entries.
    """

    for route in routes:
        if hasattr(route, "dependant"):
            yield route
            continue
        nested = getattr(route, "original_router", None)
        if nested is not None:
            yield from _api_routes(nested.routes)
        elif hasattr(route, "routes"):
            yield from _api_routes(route.routes)


def _probe_app() -> FastAPI:
    """A standalone app whose routes use the production annotation."""

    probe_app = FastAPI()

    @probe_app.get("/probe")
    async def probe(session: deps.DbSession) -> dict[str, bool]:
        return {"ok": True}

    @probe_app.get("/boom")
    async def boom(session: deps.DbSession) -> dict[str, bool]:
        raise RuntimeError("boom")

    return probe_app


async def _call_app(
    probe_app: FastAPI,
    path: str,
    flag_at_response_start: Callable[[], bool],
    observed: list[bool],
) -> None:
    """Drive one request and sample the session state when the response starts.

    `send` is called by the ASGI app itself, so the sampled value is the state
    FastAPI had already reached at `http.response.start` — the moment a network
    client can act on the response. The caller owns `observed` so a failing
    request still leaves its sample behind.
    """

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        if message["type"] == "http.response.start":
            observed.append(flag_at_response_start())

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "client": ("test", 123),
        "server": ("test", 80),
    }
    await probe_app(scope, receive, send)


def test_db_session_dependency_is_function_scoped() -> None:
    metadata = deps.DbSession.__metadata__
    assert len(metadata) == 1
    depends = metadata[0]
    assert isinstance(depends, DependsParam)
    assert depends.dependency is deps._get_db
    assert depends.scope == "function"


def test_every_route_reaches_the_database_with_function_scope() -> None:
    found = 0
    for route in _api_routes(app.routes):
        for sub_dependant in _db_dependencies(route.dependant):
            found += 1
            assert sub_dependant.scope == "function", (
                f"{route.path} uses an unscoped Depends(_get_db); every route "
                "must go through DbSession so the commit lands before the "
                "response is sent"
            )

    assert found > 0, "no route depends on _get_db — has the wiring moved?"


async def test_commit_runs_before_the_response_starts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_session = _FakeSession()
    monkeypatch.setattr(deps, "database", _FakeDatabase(fake_session))
    observed: list[bool] = []

    await _call_app(_probe_app(), "/probe", lambda: fake_session.committed, observed)

    assert observed == [True], (
        "the DB commit ran after http.response.start; a client can race the "
        "transaction (issue #510)"
    )
    assert fake_session.committed is True


async def test_rollback_runs_before_the_error_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_session = _FakeSession()
    monkeypatch.setattr(deps, "database", _FakeDatabase(fake_session))
    observed: list[bool] = []

    with pytest.raises(RuntimeError, match="boom"):
        await _call_app(
            _probe_app(), "/boom", lambda: fake_session.rolled_back, observed
        )

    assert observed == [True], "rollback did not precede the 500 response"
    assert fake_session.rolled_back is True
    assert fake_session.committed is False
