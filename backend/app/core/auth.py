from typing import Annotated
from uuid import UUID

import httpx
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import settings
from app.repositories.db import one, transaction

bearer = HTTPBearer(auto_error=False)


async def principal(request: Request, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> UUID:
    if not credentials or len(credentials.credentials) > 8192:
        raise HTTPException(401, 'Sign in to continue.', headers={'WWW-Authenticate': 'Bearer'})
    config = settings()
    if not config.supabase_url or not config.supabase_anon_key:
        raise HTTPException(503, 'Live authentication is not configured.')
    try:
        result = await request.app.state.http.get(f'{config.supabase_url.rstrip("/")}/auth/v1/user', headers={
            'Authorization': f'Bearer {credentials.credentials}', 'apikey': config.supabase_anon_key,
        })
        if result.status_code in (400, 401, 403):
            raise HTTPException(401, 'The session is invalid or expired.')
        result.raise_for_status()
        user = UUID(result.json()['id'])
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise HTTPException(503, 'Authentication is temporarily unavailable.') from exc
    async with transaction(user) as conn:
        profile = await one(conn, 'SELECT active FROM profiles WHERE id=:id', id=user)
    if not profile or not profile['active']:
        raise HTTPException(403, 'This account does not have active access.')
    return user


User = Annotated[UUID, Depends(principal)]


async def member(conn, workspace: UUID, user: UUID, *, roles: tuple[str, ...] = ()) -> str:
    row = await one(conn, 'SELECT role FROM workspace_members WHERE workspace_id=:ws AND user_id=:user', ws=workspace, user=user)
    if not row:
        raise HTTPException(404, 'Workspace not found.')
    if roles and row['role'] not in roles:
        raise HTTPException(403, 'Your workspace role cannot perform this action.')
    return row['role']


EDITORS = ('owner', 'administrator', 'member')
ADMINS = ('owner', 'administrator')
