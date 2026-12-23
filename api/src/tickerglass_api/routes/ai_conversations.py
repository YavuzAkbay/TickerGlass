"""Saved Ask AI conversations (docs/design/roadmap-v4.md D6a). Plain user data: readable and
writable whether or not an AI backend is configured."""

import json
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import delete, select

from .. import models as m
from ..deps import OwnedSessionDep
from ..ownership import id_taken_by_other, owned_get
from ..userdata import schemas as s
from ..userdata.aiconv import slim_messages

router = APIRouter(prefix="/ai/conversations", tags=["ai"])


def _get(session: OwnedSessionDep, conv_id: str) -> m.AiConversation:
    row = owned_get(session, m.AiConversation, conv_id)
    if row is None:
        raise HTTPException(404, f"conversation not found: {conv_id}")
    return row


def _summary(row: m.AiConversation) -> s.AiConversationSummary:
    return s.AiConversationSummary(
        id=row.id,
        symbol=row.symbol,
        title=row.title,
        model=row.model,
        message_count=row.message_count,
        created_at=s.aware(row.created_at),
        updated_at=s.aware(row.updated_at),
    )


def _clean_symbol(symbol: str) -> str:
    return symbol.strip().upper()


@router.get("", response_model=s.AiConversationList)
def list_conversations(
    session: OwnedSessionDep,
    symbol: Annotated[str | None, Query(max_length=64)] = None,
    limit: Annotated[int, Query(ge=1, le=s.MAX_AI_CONVERSATIONS)] = 50,
) -> s.AiConversationList:
    """Newest first, without messages; `symbol` is an exact (upper-cased) filter."""
    q = select(m.AiConversation).order_by(m.AiConversation.updated_at.desc(), m.AiConversation.id)
    if symbol is not None:
        q = q.where(m.AiConversation.symbol == _clean_symbol(symbol))
    return s.AiConversationList(items=[_summary(r) for r in session.scalars(q.limit(limit))])


@router.delete("", status_code=204)
def clear_symbol(
    session: OwnedSessionDep, symbol: Annotated[str, Query(min_length=1, max_length=64)]
) -> Response:
    """Delete every saved conversation of one symbol."""
    session.execute(
        delete(m.AiConversation).where(m.AiConversation.symbol == _clean_symbol(symbol))
    )
    session.commit()
    return Response(status_code=204)


@router.get("/{conv_id}", response_model=s.AiConversation)
def get_conversation(session: OwnedSessionDep, conv_id: str) -> s.AiConversation:
    row = _get(session, conv_id)
    return s.AiConversation(**_summary(row).model_dump(), messages=row.messages)


@router.put("/{conv_id}", response_model=s.AiConversationSummary)
def put_conversation(
    session: OwnedSessionDep, conv_id: str, body: s.AiConversationPut
) -> s.AiConversationSummary:
    """Upsert; `createdAt` is kept on update. Creating the 301st conversation drops the
    oldest (by `updatedAt`)."""
    if len(conv_id) > 36:
        raise HTTPException(422, "id too long")
    if len(body.messages) > s.MAX_AI_MESSAGES:
        raise HTTPException(413, f"at most {s.MAX_AI_MESSAGES} messages per conversation")
    messages = slim_messages(body.messages)
    if len(json.dumps(messages, separators=(",", ":")).encode()) > s.MAX_AI_BYTES:
        raise HTTPException(413, "conversation too large")
    t = s.now()
    row = owned_get(session, m.AiConversation, conv_id)
    if row is None:
        if id_taken_by_other(session, m.AiConversation, conv_id):
            raise HTTPException(409, f"conversation id in use: {conv_id}")
        row = m.AiConversation(id=conv_id, created_at=t)
        session.add(row)
    row.symbol = body.symbol
    row.title = body.title
    row.model = body.model
    row.messages = messages
    row.message_count = len(messages)
    row.updated_at = t
    session.flush()
    stale = session.scalars(
        select(m.AiConversation.id)
        .order_by(m.AiConversation.updated_at.desc(), m.AiConversation.id)
        .offset(s.MAX_AI_CONVERSATIONS)
    ).all()
    if stale:
        session.execute(delete(m.AiConversation).where(m.AiConversation.id.in_(stale)))
    session.commit()
    return _summary(row)


@router.patch("/{conv_id}", response_model=s.AiConversationSummary)
def rename_conversation(
    session: OwnedSessionDep, conv_id: str, body: s.AiConversationPatch
) -> s.AiConversationSummary:
    row = _get(session, conv_id)
    row.title = body.title
    session.commit()
    return _summary(row)


@router.delete("/{conv_id}", status_code=204)
def delete_conversation(session: OwnedSessionDep, conv_id: str) -> Response:
    session.delete(_get(session, conv_id))
    session.commit()
    return Response(status_code=204)
