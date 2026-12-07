"""Security response headers are part of the API contract.

Driven over the real app like `test_unauthorized_response_headers.py`: the
headers must be present on error responses too, because a 401 is the first
thing an unauthenticated caller sees.
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from main import SecurityHeadersMiddleware, _docs_urls, app

DOC_PATHS = ("/docs", "/redoc", "/openapi.json")


async def _get(path: str) -> Any:
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.get(path)


def _app_with_security_headers(*, hsts: bool) -> FastAPI:
    test_app = FastAPI()
    test_app.add_middleware(SecurityHeadersMiddleware, hsts=hsts)

    @test_app.get("/api/example")
    async def example() -> dict[str, bool]:
        return {"ok": True}

    @test_app.get("/apix/example")
    async def not_api() -> dict[str, bool]:
        return {"ok": True}

    return test_app


async def _statuses(test_app: FastAPI, paths: tuple[str, ...]) -> dict[str, int]:
    async with AsyncClient(
        transport=ASGITransport(app=test_app), base_url="http://test"
    ) as client:
        return {path: (await client.get(path)).status_code for path in paths}


async def test_unauthenticated_api_response_has_security_headers() -> None:
    response = await _get("/api/admin/users")

    assert response.status_code == 401
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["cache-control"] == "no-store"


async def test_health_has_nosniff_but_is_not_forced_no_store() -> None:
    response = await _get("/health")

    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "cache-control" not in response.headers


async def test_cache_control_is_scoped_to_the_api_path_boundary() -> None:
    async with AsyncClient(
        transport=ASGITransport(app=_app_with_security_headers(hsts=False)),
        base_url="http://test",
    ) as client:
        response = await client.get("/apix/example")

    assert response.status_code == 200
    assert "cache-control" not in response.headers


async def test_hsts_is_emitted_only_when_enabled() -> None:
    async with AsyncClient(
        transport=ASGITransport(app=_app_with_security_headers(hsts=True)),
        base_url="http://test",
    ) as client:
        secured = await client.get("/api/example")

    assert (
        secured.headers["strict-transport-security"]
        == "max-age=31536000; includeSubDomains"
    )

    async with AsyncClient(
        transport=ASGITransport(app=_app_with_security_headers(hsts=False)),
        base_url="http://test",
    ) as client:
        plain = await client.get("/api/example")

    assert "strict-transport-security" not in plain.headers


async def test_docs_routes_are_gated_by_the_debug_flag() -> None:
    enabled = await _statuses(FastAPI(**_docs_urls(True)), DOC_PATHS)
    disabled = await _statuses(FastAPI(**_docs_urls(False)), DOC_PATHS)

    assert enabled == {path: 200 for path in DOC_PATHS}
    assert disabled == {path: 404 for path in DOC_PATHS}
