import asyncio
import json
import logging
from contextlib import suppress
from dataclasses import asdict
from time import monotonic
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from app.api.documents import original
from app.core.auth import User, member
from app.core.config import settings
from app.repositories.common import quota
from app.repositories.db import execute, one, require, rows, transaction
from app.repositories.retrieval import retrieve
from app.schemas.requests import Chat, Rating, Title
from app.services.datasets import analyze_dataset
from app.services.storage import Storage

router = APIRouter(prefix='/workspaces/{ws}')
log = logging.getLogger('knowledge.chat')


@router.get('/conversations')
async def conversations(ws: UUID, user: User, q: str = Query('', max_length=200), limit: int = Query(50, ge=1, le=100),
                        offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, '''SELECT id,title,created_at,updated_at FROM conversations
            WHERE workspace_id=:ws AND user_id=:user AND strpos(lower(title),lower(:q))>0
            ORDER BY updated_at DESC,id LIMIT :limit OFFSET :offset''', ws=ws, user=user, q=q, limit=limit, offset=offset)}


@router.post('/conversations', status_code=201)
async def create_conversation(ws: UUID, body: Title, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return await create_thread(conn, ws, user, body.title)


async def create_thread(conn, workspace, user, title):
    return await require(conn, '''INSERT INTO conversations(workspace_id,user_id,title)
        VALUES(:ws,:user,:title) RETURNING id,title,created_at,updated_at''', ws=workspace, user=user, title=title)


@router.get('/conversations/{cid}')
async def conversation(ws: UUID, cid: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await require(conn, 'SELECT id,title,created_at,updated_at FROM conversations WHERE workspace_id=:ws AND id=:id', ws=ws, id=cid)
        item['messages'] = await rows(conn, '''SELECT * FROM (
            SELECT m.id,m.role,m.content,m.created_at,COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'label',c.label,'title',c.title,'document_id',c.document_id,'page',c.page,
                'excerpt',CASE WHEN d.id IS NOT NULL AND d.deleted_at IS NULL THEN c.excerpt ELSE '' END
            ) ORDER BY c.label) FROM message_citations c LEFT JOIN documents d ON d.id=c.document_id WHERE c.message_id=m.id),'[]') AS citations
            FROM messages m WHERE m.workspace_id=:ws AND m.conversation_id=:id ORDER BY m.created_at DESC,m.id DESC LIMIT 200
            ) recent ORDER BY created_at ASC,id ASC''', ws=ws, id=cid)
        return item


@router.patch('/conversations/{cid}')
async def rename(ws: UUID, cid: UUID, body: Title, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return await require(conn, 'UPDATE conversations SET title=:title WHERE workspace_id=:ws AND id=:id RETURNING id,title',
                             title=body.title, ws=ws, id=cid)


@router.delete('/conversations/{cid}', status_code=204)
async def delete(ws: UUID, cid: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        await require(conn, 'DELETE FROM conversations WHERE workspace_id=:ws AND id=:id RETURNING id', ws=ws, id=cid)


async def prepare(workspace, user, body, *, report=False):
    async with transaction(user) as conn:
        await member(conn, workspace, user)
        await quota(conn, workspace, user, generation=True)
        cid = body.conversation_id
        history = []
        if not report:
            if not cid:
                thread = await create_thread(conn, workspace, user, body.question.strip()[:100])
                cid = thread['id']
            else:
                await require(conn, 'SELECT id FROM conversations WHERE workspace_id=:ws AND id=:cid FOR UPDATE', ws=workspace, cid=cid)
                running = await one(conn, """SELECT id FROM agent_executions WHERE conversation_id=:cid
                    AND status='running' AND created_at>now()-interval '5 minutes' LIMIT 1""", cid=cid)
                if running:
                    raise HTTPException(409, 'This conversation already has an active answer.')
                history = await rows(conn, '''SELECT role,content FROM (SELECT role,content,created_at FROM messages
                    WHERE conversation_id=:cid ORDER BY created_at DESC,id DESC LIMIT 8) recent ORDER BY created_at''', cid=cid)
            await execute(conn, "INSERT INTO messages(workspace_id,conversation_id,role,content) VALUES(:ws,:cid,'user',:content)",
                          ws=workspace, cid=cid, content=body.question)
            await execute(conn, 'UPDATE conversations SET updated_at=now() WHERE id=:cid', cid=cid)
        eid = await require(conn, '''INSERT INTO agent_executions(workspace_id,user_id,conversation_id,question,mode,request)
            VALUES(:ws,:user,:cid,:question,:mode,CAST(:body AS jsonb)) RETURNING id''',
            ws=workspace, user=user, cid=cid, question=body.question, mode=body.mode, body=body.model_dump_json())
        return cid, eid['id'], history


async def selected_dataset(request, workspace, user, document, **options):
    async with transaction(user) as conn:
        await member(conn, workspace, user)
        item = await original(conn, workspace, document)
    data = await Storage(request.app.state.http).get(item['storage_path'])
    return await asyncio.to_thread(analyze_dataset, item['filename'], data, **options)


async def workflow(request, workspace, user, execution, body, history, queue=None):
    from app.agents.workflow import Evidence, run_workflow

    provider = request.app.state.chat_providers.get(body.model, request.app.state.provider)
    config = settings()

    async def fetch():
        items = await retrieve(provider, workspace, user, body.question, body)
        if not items and body.document_ids and body.mode in ('summary', 'summarization', 'report', 'comparison', 'dataset', 'data_analysis', 'data'):
            async with transaction(user) as conn:
                items = await rows(conn, '''SELECT c.id AS chunk_id,d.id AS document_id,d.title,c.page,c.content AS excerpt,0.5 AS score
                    FROM documents d JOIN LATERAL (
                        SELECT id,page,content FROM document_chunks WHERE document_id=d.id
                        AND version_id=(SELECT id FROM document_versions WHERE document_id=d.id ORDER BY version DESC LIMIT 1)
                        ORDER BY ordinal LIMIT 5) c ON true
                    WHERE d.workspace_id=:ws AND d.id=ANY(CAST(:ids AS uuid[])) AND d.status='ready' AND d.deleted_at IS NULL
                    AND (CAST(:kb AS uuid) IS NULL OR d.knowledge_base_id=:kb)
                    AND (CAST(:category AS text) IS NULL OR d.category=:category)
                    AND (CAST(:from_date AS date) IS NULL OR d.created_at>=:from_date)
                    AND (CAST(:to_date AS date) IS NULL OR d.created_at<CAST(:to_date AS date)+1)
                    ORDER BY d.id LIMIT 12''',
                    ws=workspace, ids=body.document_ids, kb=body.knowledge_base_id, category=body.category,
                    from_date=body.date_from,to_date=body.date_to)
        return [Evidence(str(item['chunk_id']), str(item['document_id']), item['title'], item['excerpt'],
                         page=item['page'], score=float(item['score'])) for item in items]

    async def event(item):
        async with transaction(user) as conn:
            await execute(conn, '''INSERT INTO agent_events(workspace_id,execution_id,agent,status,duration_ms,tokens,summary)
                VALUES(:ws,:id,:agent,:status,:duration,:tokens,:summary)''', ws=workspace, id=execution, agent=item.agent,
                status=item.status, duration=item.duration_ms, tokens=item.tokens, summary=item.message)
        if queue is not None:
            queue.put_nowait({'type': 'event', **asdict(item)})

    async def token(value):
        queue.put_nowait({'type': 'token', 'text': value})

    async def analyze():
        result = await selected_dataset(request, workspace, user, body.document_ids[0], question=body.question)
        return {**result, 'document_id': str(body.document_ids[0])}

    data_modes = {'data', 'dataset', 'data_analysis', 'Data Analysis'}
    return await run_workflow(body.question, body.mode, fetch, provider, history=history,
                              on_event=event, on_token=token if queue is not None else None,
                              analysis=analyze if body.document_ids and body.mode in data_modes else None,
                              token_budget=config.token_budget, timeout_seconds=config.ai_timeout_seconds)


async def close_execution(conn, workspace, user, execution, status, duration, tokens=0, error=None):
    await execute(conn, '''UPDATE agent_executions SET status=:status,duration_ms=:duration,tokens=:tokens,error=:error
        WHERE workspace_id=:ws AND id=:id''', status=status, duration=duration, tokens=tokens, error=error, ws=workspace, id=execution)
    if tokens or status == 'succeeded':
        await execute(conn, '''INSERT INTO usage_logs(workspace_id,user_id,execution_id,tokens,duration_ms)
            VALUES(:ws,:user,:id,:tokens,:duration)''', ws=workspace, user=user, id=execution, tokens=tokens, duration=duration)


async def end_with_error(workspace, user, execution, status, started, message):
    try:
        async with transaction(user) as conn:
            await close_execution(conn, workspace, user, execution, status, int((monotonic() - started) * 1000), error=message)
    except Exception as exc:
        log.warning('Execution bookkeeping failed (%s)', type(exc).__name__)


async def persist_answer(workspace, user, cid, execution, result):
    async with transaction(user) as conn:
        message = await require(conn, """INSERT INTO messages(workspace_id,conversation_id,role,content)
            VALUES(:ws,:cid,'assistant',:content) RETURNING id""", ws=workspace, cid=cid, content=result.answer)
        for citation in result.citations:
            await execute(conn, '''INSERT INTO message_citations(workspace_id,message_id,document_id,chunk_id,label,title,page,excerpt)
                SELECT :ws,:message,d.id,c.id,:label,:title,:page,:excerpt FROM documents d
                LEFT JOIN document_chunks c ON c.id=:chunk AND c.document_id=d.id
                WHERE d.id=:doc AND d.workspace_id=:ws AND d.deleted_at IS NULL''',
                ws=workspace, message=message['id'], doc=UUID(citation.document_id), chunk=UUID(citation.chunk_id),
                label=citation.label, title=citation.title, page=citation.page, excerpt=citation.excerpt)
        await execute(conn, 'UPDATE conversations SET updated_at=now() WHERE id=:id', id=cid)
        await close_execution(conn, workspace, user, execution, 'succeeded', result.duration_ms, result.tokens)
    return message['id']


async def streaming(request, workspace, user, body):
    if body.model and body.model != request.app.state.provider.model and body.model not in request.app.state.chat_providers:
        raise HTTPException(422, 'Select an enabled chat model.')
    cid, execution, history = await prepare(workspace, user, body)

    async def events():
        queue = asyncio.Queue()
        started = monotonic()

        async def run():
            try:
                result = await workflow(request, workspace, user, execution, body, history, queue)
                mid = await persist_answer(workspace, user, cid, execution, result)
                queue.put_nowait({'type': 'done', 'answer': result.answer, 'citations': [asdict(c) for c in result.citations],
                                  'conversation_id': cid, 'message_id': mid})
            except asyncio.CancelledError:
                await end_with_error(workspace, user, execution, 'cancelled', started, 'The client stopped generation.')
                raise
            except Exception as exc:
                log.warning('Answer failed (%s)', type(exc).__name__)
                message = 'The answer could not be completed. Check the live configuration or try again.'
                await end_with_error(workspace, user, execution, 'failed', started, message)
                queue.put_nowait({'type': 'error', 'message': message})

        task = asyncio.create_task(run())
        try:
            yield json.dumps({'type': 'start', 'conversation_id': str(cid), 'execution_id': str(execution)}) + '\n'
            while True:
                try:
                    packet = await asyncio.wait_for(queue.get(), 12)
                except TimeoutError:
                    packet = {'type': 'heartbeat'}
                yield json.dumps(packet, default=str) + '\n'
                if packet['type'] in ('done', 'error'):
                    break
        finally:
            if not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task

    return StreamingResponse(events(), media_type='application/x-ndjson',
                             headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})


@router.post('/chat/stream')
async def chat(ws: UUID, body: Chat, user: User, request: Request):
    return await streaming(request, ws, user, body)


@router.get('/agents')
async def agents(ws: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, 'SELECT slug AS id,slug,name,description FROM agents ORDER BY created_at,slug')}


@router.get('/models')
async def models(ws: UUID, user: User, request: Request):
    async with transaction(user) as conn:
        await member(conn, ws, user)
    default = request.app.state.provider.model
    return {'default': default, 'items': [default, *request.app.state.chat_providers]}


@router.get('/agent-executions')
async def executions(ws: UUID, user: User, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, '''SELECT id,question,mode,status,duration_ms,tokens,error,created_at,conversation_id
            FROM agent_executions WHERE workspace_id=:ws ORDER BY created_at DESC,id LIMIT :limit OFFSET :offset''',
                                    ws=ws, limit=limit, offset=offset)}


@router.get('/agent-executions/{eid}')
async def execution_detail(ws: UUID, eid: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await require(conn, '''SELECT id,question,mode,status,duration_ms,tokens,error,created_at,conversation_id
            FROM agent_executions WHERE id=:id AND workspace_id=:ws''', ws=ws, id=eid)
        item['events'] = await rows(conn, '''SELECT id,agent,status,duration_ms,tokens,summary AS message,created_at FROM agent_events
            WHERE execution_id=:id AND workspace_id=:ws ORDER BY created_at,id''', id=eid, ws=ws)
        return item


@router.post('/agent-executions/{eid}/retry')
async def retry_execution(ws: UUID, eid: UUID, user: User, request: Request):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await require(conn, 'SELECT request,conversation_id FROM agent_executions WHERE workspace_id=:ws AND id=:id', ws=ws, id=eid)
    body = Chat.model_validate({**item['request'], 'conversation_id': item['conversation_id']})
    return await streaming(request, ws, user, body)


@router.post('/feedback')
async def feedback(ws: UUID, body: Rating, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        await require(conn, "SELECT id FROM messages WHERE id=:id AND workspace_id=:ws AND role='assistant'", id=body.message_id, ws=ws)
        return await require(conn, '''INSERT INTO feedback(workspace_id,user_id,message_id,rating,comment)
            VALUES(:ws,:user,:message,:rating,:comment) ON CONFLICT(user_id,message_id)
            DO UPDATE SET rating=excluded.rating,comment=excluded.comment RETURNING id,rating''', ws=ws, user=user,
            message=body.message_id, rating=body.rating, comment=body.comment)
