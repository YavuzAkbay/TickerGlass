"""`/api/orderflow/sources`: connecting a stock Level 2 source (admins only).

Secrets travel inwards only, with one exception: the address of a browser login page
(`login.url`) has to contain the app key, so it is given only to the source's owner or to the
admin who just entered the keys. Errors never repeat what was sent. Every change answers with
the whole list."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from ..deps import AdminDep
from ..services.orderflow.sources.service import SourceInputError, SourceService

router = APIRouter(prefix="/orderflow/sources", tags=["orderflow"])


def get_sources(request: Request) -> SourceService:
    service: SourceService = request.app.state.orderflow_sources
    return service


ServiceDep = Annotated[SourceService, Depends(get_sources)]


class ConfigBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    values: dict[str, str | None] = Field(default_factory=dict, max_length=20)
    shared: bool | None = None


class LoginBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    redirect: str = Field(max_length=4000)


class ActiveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str | None = Field(max_length=32)


def _error(exc: SourceInputError) -> JSONResponse:
    return JSONResponse({"detail": str(exc), "code": exc.code}, status_code=exc.status)


@router.get("")
async def sources(service: ServiceDep, who: AdminDep) -> dict[str, Any]:
    return service.view(who.id)


@router.put("/active", response_model=None)
async def set_active(
    body: ActiveBody, service: ServiceDep, who: AdminDep
) -> dict[str, Any] | JSONResponse:
    try:
        await service.activate(body.id)
    except SourceInputError as exc:
        return _error(exc)
    return service.view(who.id)


@router.put("/{source_id}/config", response_model=None)
async def save_config(
    source_id: str, body: ConfigBody, service: ServiceDep, who: AdminDep
) -> dict[str, Any] | JSONResponse:
    try:
        await service.configure(source_id, body.values, body.shared, who.id)
    except SourceInputError as exc:
        return _error(exc)
    return service.view(who.id)


@router.delete("/{source_id}/config", response_model=None)
async def remove_config(
    source_id: str, service: ServiceDep, who: AdminDep
) -> dict[str, Any] | JSONResponse:
    try:
        await service.remove(source_id)
    except SourceInputError as exc:
        return _error(exc)
    return service.view(who.id)


@router.post("/{source_id}/login", response_model=None)
async def login(
    source_id: str, body: LoginBody, service: ServiceDep, who: AdminDep
) -> dict[str, Any] | JSONResponse:
    try:
        await service.login(source_id, body.redirect, who.id)
    except SourceInputError as exc:
        return _error(exc)
    return service.view(who.id)


@router.post("/{source_id}/test", response_model=None)
async def test_source(
    source_id: str, service: ServiceDep, who: AdminDep
) -> dict[str, Any] | JSONResponse:
    try:
        return await service.test(source_id, who.id)
    except SourceInputError as exc:
        return _error(exc)
