import json
from contextlib import asynccontextmanager
from functools import lru_cache
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings


@lru_cache
def engine():
    url = settings().database_url
    if not url:
        raise HTTPException(503, 'Live database is not configured.')
    if url.startswith(('postgres://', 'postgresql://', 'postgresql+psycopg://')):
        url = 'postgresql+asyncpg://' + url.split('://', 1)[1]
    parsed = make_url(url)
    options = {'timeout': 5, 'command_timeout': 20}
    if 'sslmode' in parsed.query:
        options['ssl'] = parsed.query['sslmode']
        parsed = parsed.difference_update_query(['sslmode'])
    return create_async_engine(parsed, pool_pre_ping=True, pool_size=5, max_overflow=5,
                               connect_args=options, hide_parameters=True)


@asynccontextmanager
async def transaction(user: UUID | None = None):
    async with engine().begin() as conn:
        await execute(conn, 'SET LOCAL search_path = knowledge, extensions, public')
        await execute(conn, "SET LOCAL statement_timeout = '15s'")
        if user is not None:
            await execute(conn, 'SET LOCAL ROLE authenticated')
            await execute(conn, "SELECT set_config('request.jwt.claims', :claims, true)",
                          claims=json.dumps({'sub': str(user), 'role': 'authenticated'}))
        yield conn


async def execute(conn, query, **params):
    return await conn.execute(text(query), params)


async def rows(conn, query, **params):
    result = await execute(conn, query, **params)
    return [dict(row) for row in result.mappings()]


async def one(conn, query, **params):
    result = await execute(conn, query, **params)
    row = result.mappings().first()
    return dict(row) if row is not None else None


async def require(conn, query, **params):
    result = await one(conn, query, **params)
    if result is None:
        raise HTTPException(404, 'Resource not found.')
    return result
