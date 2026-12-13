import json

from fastapi import HTTPException

from app.core.config import settings
from app.repositories.db import execute, one


async def audit(conn, workspace, user, action, entity=None, **details):
    await execute(conn, '''INSERT INTO audit_logs(workspace_id,user_id,action,entity_id,details)
                           VALUES(:ws,:user,:action,:entity,CAST(:details AS jsonb))''',
                  ws=workspace, user=user, action=action, entity=entity, details=json.dumps(details))


async def quota(conn, workspace, user, *, generation=False):
    config = settings()
    row = await one(conn, """
        INSERT INTO rate_limits(workspace_id,user_id,window_start,requests)
        VALUES(:ws,:user,date_trunc('minute', now()),1)
        ON CONFLICT(workspace_id,user_id,window_start) DO UPDATE SET requests=rate_limits.requests+1
        RETURNING requests
    """, ws=workspace, user=user)
    if row['requests'] > config.ai_requests_per_minute:
        raise HTTPException(429, 'AI request limit reached. Try again in a minute.', headers={'Retry-After': '60'})
    if generation:
        usage = await one(conn, """
            SELECT COALESCE(SUM(tokens),0) AS tokens FROM usage_logs
            WHERE workspace_id=:ws AND user_id=:user AND created_at >= date_trunc('day', now())
        """, ws=workspace, user=user)
        if usage['tokens'] >= config.daily_token_limit:
            raise HTTPException(429, 'Your daily AI usage limit has been reached.')
