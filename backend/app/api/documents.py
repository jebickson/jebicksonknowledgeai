import hashlib
from pathlib import PurePath
from uuid import UUID, uuid4

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile

from app.core.auth import EDITORS, User, member
from app.core.config import settings
from app.repositories.common import audit
from app.repositories.db import execute, one, require, rows, transaction
from app.schemas.requests import Metadata
from app.services.ingestion import validate_upload
from app.services.storage import Storage

router = APIRouter(prefix='/workspaces/{ws}/documents')
CONTENT_TYPES = {
    'pdf': 'application/pdf',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'txt': 'text/plain',
    'md': 'text/markdown',
    'markdown': 'text/markdown',
    'csv': 'text/csv',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}


async def original(conn, workspace, document):
    return await require(conn, '''SELECT d.id,d.title,d.filename,d.status,v.id AS version_id,v.version,
        v.storage_path,v.size_bytes FROM documents d
        JOIN LATERAL (SELECT * FROM document_versions WHERE document_id=d.id ORDER BY version DESC LIMIT 1) v ON true
        WHERE d.workspace_id=:ws AND d.id=:id AND d.deleted_at IS NULL''', ws=workspace, id=document)


@router.get('')
async def list_documents(ws: UUID, user: User, q: str = Query('', max_length=200), knowledge_base_id: UUID | None = None,
                         limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        query = '''SELECT d.id,d.title,d.filename,d.category,d.tags,d.status,d.pages,d.error,d.created_at,
            d.updated_at,d.knowledge_base_id,v.version,v.size_bytes,j.progress,j.attempts
            FROM documents d
            LEFT JOIN LATERAL (SELECT id,version,size_bytes FROM document_versions WHERE document_id=d.id ORDER BY version DESC LIMIT 1) v ON true
            LEFT JOIN LATERAL (SELECT progress,attempts FROM processing_jobs WHERE version_id=v.id ORDER BY created_at DESC LIMIT 1) j ON true
            WHERE d.workspace_id=:ws AND d.deleted_at IS NULL
            AND (CAST(:kb AS uuid) IS NULL OR d.knowledge_base_id=:kb)
            AND (:q = '' OR strpos(lower(concat_ws(' ',d.title,d.filename,d.category,array_to_string(d.tags,' '))),lower(:q)) > 0)
            ORDER BY d.created_at DESC,d.id LIMIT :limit OFFSET :offset'''
        return {'items': await rows(conn, query, ws=ws, kb=knowledge_base_id, q=q.strip(), limit=limit, offset=offset)}


@router.post('', status_code=202)
@router.post('/{document_id}/versions', status_code=202)
async def upload(ws: UUID, user: User, request: Request, file: UploadFile = File(...),
                 knowledge_base_id: UUID | None = Form(None), category: str = Form('', max_length=80),
                 tags: str = Form('', max_length=400), document_id: UUID | None = None):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
    config = settings()
    limit = config.max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, f'Files are limited to {config.max_upload_mb} MB.')
    filename = PurePath((file.filename or '').replace('\\', '/')).name[:255]
    try:
        extension = validate_upload(filename, data, limit).lstrip('.')
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    storage = Storage(request.app.state.http)
    version_id = uuid4()
    path = f'{ws}/{version_id}.{extension}'
    checksum = hashlib.sha256(data).hexdigest()
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
        await execute(conn, "SELECT pg_advisory_xact_lock(hashtextextended(CAST(CAST(:ws AS uuid) AS text), 17))", ws=ws)
        duplicate = await one(conn, '''SELECT d.id FROM document_versions v JOIN documents d ON d.id=v.document_id
            WHERE v.workspace_id=:ws AND v.sha256=:checksum AND d.deleted_at IS NULL LIMIT 1''', ws=ws, checksum=checksum)
        if duplicate:
            raise HTTPException(409, 'An identical file already exists in this workspace.')
        version = 1
        if document_id:
            current = await original(conn, ws, document_id)
            if current['status'] in ('queued', 'processing'):
                raise HTTPException(409, 'Wait for the current version to finish processing.')
            if PurePath(current['filename']).suffix.casefold() != PurePath(filename).suffix.casefold():
                raise HTTPException(422, 'A new version must use the same file format.')
            version = current['version'] + 1
            await execute(conn, "UPDATE documents SET status='queued',error=NULL,pages=NULL,filename=:filename WHERE id=:id",
                          id=document_id, filename=filename)
        else:
            base = await require(conn, '''SELECT id FROM knowledge_bases WHERE workspace_id=:ws
                AND (CAST(:kb AS uuid) IS NULL OR id=:kb) ORDER BY (name='General') DESC,created_at LIMIT 1''',
                                 ws=ws, kb=knowledge_base_id)
            document_id = uuid4()
            await execute(conn, '''INSERT INTO documents(id,workspace_id,knowledge_base_id,title,filename,category,tags,created_by)
                VALUES(:id,:ws,:kb,:title,:filename,:category,:tags,:user)''',
                id=document_id, ws=ws, kb=base['id'], title=PurePath(filename).stem[:200], filename=filename,
                category=category, tags=list(dict.fromkeys(tag.strip() for tag in tags.split(',') if tag.strip()))[:20], user=user)
        content_type = CONTENT_TYPES[extension]
        await execute(conn, '''INSERT INTO document_versions(id,workspace_id,document_id,version,storage_path,sha256,size_bytes,content_type)
            VALUES(:vid,:ws,:doc,:version,:path,:checksum,:size,:content_type)''', vid=version_id, ws=ws, doc=document_id,
            version=version, path=path, checksum=checksum, size=len(data), content_type=content_type)
        job = await require(conn, '''INSERT INTO processing_jobs(workspace_id,document_id,version_id)
            VALUES(:ws,:doc,:vid) RETURNING id''', ws=ws, doc=document_id, vid=version_id)
        await audit(conn, ws, user, 'document.uploaded', document_id, version=version)
        await storage.put(path, data, content_type)
    return {'id': document_id, 'job_id': job['id'], 'status': 'queued', 'version': version}


@router.get('/{document_id}/download')
async def download(ws: UUID, document_id: UUID, user: User, request: Request):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await original(conn, ws, document_id)
    return {'url': await Storage(request.app.state.http).sign(item['storage_path']), 'filename': item['filename']}


@router.get('/{document_id}/preview')
async def preview(ws: UUID, document_id: UUID, user: User, page: int | None = Query(None, ge=1)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await original(conn, ws, document_id)
        parts = await rows(conn, '''SELECT id AS chunk_id,page,content FROM document_chunks
            WHERE workspace_id=:ws AND document_id=:doc AND version_id=:vid
            AND (CAST(:page AS integer) IS NULL OR page=:page) ORDER BY ordinal LIMIT 40''', ws=ws, doc=document_id,
                           vid=item['version_id'], page=page)
        return {'title': item['title'], 'status': item['status'], 'items': parts}


@router.get('/{document_id}/versions')
async def versions(ws: UUID, document_id: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        await original(conn, ws, document_id)
        return {'items': await rows(conn, '''SELECT id,version,size_bytes,content_type,created_at
            FROM document_versions WHERE workspace_id=:ws AND document_id=:id ORDER BY version DESC LIMIT 100''',
                                    ws=ws, id=document_id)}


@router.patch('/{document_id}')
async def update(ws: UUID, document_id: UUID, body: Metadata, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
        if body.knowledge_base_id:
            await require(conn, 'SELECT id FROM knowledge_bases WHERE workspace_id=:ws AND id=:kb',
                          ws=ws, kb=body.knowledge_base_id)
        result = await require(conn, '''UPDATE documents SET title=COALESCE(:title,title),category=COALESCE(:category,category),
            tags=COALESCE(CAST(:tags AS text[]),tags),knowledge_base_id=COALESCE(:kb,knowledge_base_id)
            WHERE id=:id AND workspace_id=:ws AND deleted_at IS NULL RETURNING id,title,category,tags,knowledge_base_id''',
            title=body.title, category=body.category, tags=body.tags, kb=body.knowledge_base_id, id=document_id, ws=ws)
        await audit(conn, ws, user, 'document.updated', document_id)
        return result


@router.post('/{document_id}/retry', status_code=202)
@router.post('/{document_id}/reindex', status_code=202)
async def retry(ws: UUID, document_id: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
        await execute(conn, "SELECT pg_advisory_xact_lock(hashtextextended(CAST(CAST(:ws AS uuid) AS text), 17))", ws=ws)
        item = await original(conn, ws, document_id)
        if item['status'] in ('queued', 'processing'):
            return {'id': document_id, 'status': item['status']}
        job = await require(conn, '''INSERT INTO processing_jobs(workspace_id,document_id,version_id)
            VALUES(:ws,:doc,:vid) RETURNING id''', ws=ws, doc=document_id, vid=item['version_id'])
        await execute(conn, "UPDATE documents SET status='queued',error=NULL WHERE id=:id", id=document_id)
        await audit(conn, ws, user, 'document.reindexed', document_id)
        return {'id': document_id, 'job_id': job['id'], 'status': 'queued'}


@router.delete('/{document_id}', status_code=204)
async def delete_document(ws: UUID, document_id: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=EDITORS)
        await execute(conn, "SELECT pg_advisory_xact_lock(hashtextextended(CAST(CAST(:ws AS uuid) AS text), 17))", ws=ws)
        await require(conn, '''UPDATE documents SET deleted_at=now(),status='deleted'
            WHERE id=:id AND workspace_id=:ws AND deleted_at IS NULL RETURNING id''', id=document_id, ws=ws)
        await audit(conn, ws, user, 'document.deleted', document_id)
