import json
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from app.core.auth import ADMINS, EDITORS, User, member
from app.repositories.common import audit
from app.repositories.db import one, require, rows, transaction
from app.schemas.requests import KnowledgeBase, Name, Preferences, Profile

router = APIRouter()


@router.get('/me')
async def me(user: User):
    async with transaction(user) as conn:
        return await require(conn, 'SELECT id,email,display_name,is_admin,active FROM profiles WHERE id=:id', id=user)


@router.patch('/me')
async def update_me(body: Profile, user: User):
    async with transaction(user) as conn:
        return await require(conn, 'UPDATE profiles SET display_name=:name WHERE id=:id RETURNING id,email,display_name,is_admin,active',
                             name=body.display_name, id=user)


@router.get('/settings')
async def preferences(user: User):
    async with transaction(user) as conn:
        return await one(conn, 'SELECT preferences FROM user_settings WHERE id=:id', id=user) or {'preferences': {}}


@router.patch('/settings')
async def update_preferences(body: Preferences, user: User):
    async with transaction(user) as conn:
        return await require(conn, '''INSERT INTO user_settings(id,preferences) VALUES(:id,CAST(:prefs AS jsonb))
                                      ON CONFLICT(id) DO UPDATE SET preferences=excluded.preferences RETURNING preferences''',
                             id=user, prefs=json.dumps(body.preferences))


@router.get('/workspaces')
async def workspaces(user: User):
    async with transaction(user) as conn:
        return {'items': await rows(conn, '''SELECT w.id,w.name,m.role FROM workspaces w
            JOIN workspace_members m ON m.workspace_id=w.id WHERE m.user_id=:id ORDER BY w.created_at''', id=user)}


@router.post('/workspaces', status_code=201)
async def create_workspace(body: Name, user: User):
    async with transaction(user) as conn:
        result = await require(conn, 'SELECT create_workspace(:name) AS id', name=body.name)
        await audit(conn, result['id'], user, 'workspace.created', result['id'])
        return {'id': result['id'], 'name': body.name, 'role': 'owner'}


@router.patch('/workspaces/{ws}')
async def rename_workspace(ws: UUID, body: Name, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=ADMINS)
        await audit(conn, ws, user, 'workspace.renamed', ws)
        return await require(conn, 'UPDATE workspaces SET name=:name WHERE id=:ws RETURNING id,name', name=body.name, ws=ws)


@router.get('/workspaces/{ws}/knowledge-bases')
async def knowledge_bases(ws: UUID, user: User, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, '''SELECT kb.id,kb.name,kb.description,kb.created_at,
            (SELECT COUNT(*) FROM documents d WHERE d.knowledge_base_id=kb.id AND d.deleted_at IS NULL) AS documents
            FROM knowledge_bases kb WHERE kb.workspace_id=:ws ORDER BY kb.created_at LIMIT :limit OFFSET :offset''',
                                    ws=ws, limit=limit, offset=offset)}


@router.post('/workspaces/{ws}/knowledge-bases', status_code=201)
async def create_base(ws: UUID, body: KnowledgeBase, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
        result = await one(conn, '''INSERT INTO knowledge_bases(workspace_id,name,description) VALUES(:ws,:name,:description)
                                    ON CONFLICT DO NOTHING RETURNING id,name,description''',
                           ws=ws, name=body.name, description=body.description)
        if not result:
            raise HTTPException(409, 'That knowledge base already exists.')
        await audit(conn, ws, user, 'knowledge_base.created', result['id'])
        return result


@router.get('/workspaces/{ws}/notifications')
async def notifications(ws: UUID, user: User, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, '''SELECT id,title,body,created_at,read_at FROM notifications
            WHERE workspace_id=:ws AND user_id=:user ORDER BY created_at DESC LIMIT :limit OFFSET :offset''',
                                    ws=ws, user=user, limit=limit, offset=offset)}


@router.patch('/workspaces/{ws}/notifications/{nid}')
async def read_notification(ws: UUID, nid: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return await require(conn, '''UPDATE notifications SET read_at=COALESCE(read_at,now())
            WHERE id=:nid AND workspace_id=:ws AND user_id=:user RETURNING id,read_at''', ws=ws, nid=nid, user=user)
