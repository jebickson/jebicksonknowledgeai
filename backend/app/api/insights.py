import asyncio
import json
from dataclasses import asdict
from time import monotonic
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from app.api.chat import close_execution, end_with_error, prepare, selected_dataset, workflow
from app.core.auth import ADMINS, User, member
from app.core.config import settings
from app.repositories.common import audit, quota
from app.repositories.db import one, require, rows, transaction
from app.repositories.retrieval import retrieve
from app.schemas.requests import Dataset, Membership, Report, Search
from app.services.providers import ProviderError
from app.services.reports import dataset_csv, export_report

router = APIRouter(prefix='/workspaces/{ws}')


@router.post('/search')
async def search(ws: UUID, body: Search, user: User, request: Request):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        if body.mode != 'keyword':
            await quota(conn, ws, user)
    try:
        items = await retrieve(request.app.state.provider, ws, user, body.query, body, body.mode, limit=25)
    except ProviderError as exc:
        raise HTTPException(503, str(exc)) from exc
    return {'items': items, 'mode': body.mode}


@router.get('/dashboard')
async def dashboard(ws: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        result = await require(conn, """SELECT
            (SELECT COUNT(*) FROM documents WHERE workspace_id=:ws AND deleted_at IS NULL) AS documents,
            (SELECT COUNT(*) FROM documents WHERE workspace_id=:ws AND status='ready' AND deleted_at IS NULL) AS processed,
            (SELECT COUNT(*) FROM conversations WHERE workspace_id=:ws) AS conversations,
            (SELECT COUNT(*) FROM agent_executions WHERE workspace_id=:ws) AS executions,
            (SELECT COUNT(*) FROM knowledge_bases WHERE workspace_id=:ws) AS knowledge_bases,
            COALESCE((SELECT SUM(tokens) FROM usage_logs WHERE workspace_id=:ws),0) AS tokens,
            COALESCE((SELECT ROUND(AVG(duration_ms)) FROM usage_logs WHERE workspace_id=:ws),0) AS average_ms""", ws=ws)
        processing = await rows(conn, '''SELECT status,COUNT(*) AS count FROM documents
            WHERE workspace_id=:ws AND deleted_at IS NULL GROUP BY status ORDER BY status''', ws=ws)
        usage = await rows(conn, '''SELECT to_char(day.date,'YYYY-MM-DD') AS date,
            COALESCE(SUM(log.tokens),0) AS tokens,COUNT(log.id) AS executions FROM
            generate_series(current_date-13,current_date,interval '1 day') AS day(date)
            LEFT JOIN usage_logs log ON log.workspace_id=:ws AND log.created_at>=day.date AND log.created_at<day.date+interval '1 day'
            GROUP BY day.date ORDER BY day.date''', ws=ws)
        agents = await rows(conn, '''SELECT agent,COUNT(*) FILTER (WHERE status='succeeded') AS succeeded,
            COUNT(*) FILTER (WHERE status='failed') AS failed,COALESCE(ROUND(AVG(duration_ms)),0) AS average_ms, SUM(tokens) AS tokens
            FROM agent_events WHERE workspace_id=:ws AND status<>'running' GROUP BY agent ORDER BY agent''', ws=ws)
        activity = await rows(conn, """SELECT * FROM (
            SELECT 'document' AS type,title,updated_at AS created_at,status FROM documents WHERE workspace_id=:ws AND deleted_at IS NULL
            UNION ALL SELECT 'execution',question,created_at,status FROM agent_executions WHERE workspace_id=:ws
            UNION ALL SELECT 'report',title,created_at,'ready' FROM reports WHERE workspace_id=:ws
            ) activity ORDER BY created_at DESC LIMIT 8""", ws=ws)
        worker = await one(conn, '''SELECT COUNT(*) FILTER(WHERE status='processing' AND lease_until>now()) AS active,
            COUNT(*) FILTER(WHERE status='queued' AND available_at<now()-interval '2 minutes') AS delayed
            FROM processing_jobs WHERE workspace_id=:ws''', ws=ws)
    state = 'Active' if worker['active'] else 'Queue delayed' if worker['delayed'] else 'Idle or awaiting work'
    return {'metrics': result, 'processing': processing, 'usage': usage, 'agents': agents,
            'activity': activity, 'health': {'api': 'Online', 'database': 'Connected', 'worker': state}}


@router.get('/analytics')
async def analytics(ws: UUID, user: User):
    return await dashboard(ws, user)


@router.post('/analytics/dataset')
async def dataset(ws: UUID, body: Dataset, user: User, request: Request, format: Literal['json', 'csv'] = 'json'):
    try:
        result = await selected_dataset(request, ws, user, body.document_id, group_by=body.group_by,
                                        value_column=body.metric, date_column=body.date_column, sheet=body.sheet)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if format == 'csv':
        table = 'grouped' if result.get('grouped') else 'columns'
        return Response(dataset_csv(result, table), media_type='text/csv',
                        headers={'Content-Disposition': 'attachment; filename="dataset-analysis.csv"'})
    return result


@router.get('/reports')
async def reports(ws: UUID, user: User, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return {'items': await rows(conn, '''SELECT id,title,kind,content,citations,created_at FROM reports
            WHERE workspace_id=:ws ORDER BY created_at DESC,id LIMIT :limit OFFSET :offset''', ws=ws, limit=limit, offset=offset)}


@router.get('/reports/{report_id}')
async def report_detail(ws: UUID, report_id: UUID, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        return await require(conn, '''SELECT id,title,kind,content,citations,created_at FROM reports
            WHERE workspace_id=:ws AND id=:id''', ws=ws, id=report_id)


@router.post('/reports', status_code=201)
async def make_report(ws: UUID, body: Report, user: User, request: Request):
    mode = {'summary': 'summary', 'comparison': 'comparison', 'dataset': 'dataset', 'research': 'report'}[body.kind]
    scoped = body.model_copy(update={'mode': mode, 'conversation_id': None})
    _, execution, _ = await prepare(ws, user, scoped, report=True)
    started = monotonic()
    try:
        async with asyncio.timeout(settings().ai_timeout_seconds + 20):
            tabular = None
            if body.kind == 'dataset':
                if len(body.document_ids) != 1:
                    raise HTTPException(422, 'Select one CSV or XLSX file for a dataset report.')
                tabular = await selected_dataset(request, ws, user, body.document_ids[0])
            result = await workflow(request, ws, user, execution, scoped, [])
            async with transaction(user) as conn:
                await member(conn, ws, user)
                report = await require(conn, '''INSERT INTO reports(workspace_id,user_id,title,kind,content,citations,tabular)
                    VALUES(:ws,:user,:title,:kind,:content,CAST(:citations AS jsonb),CAST(:tabular AS jsonb))
                    RETURNING id,title,kind,content,citations,created_at''', ws=ws, user=user, title=body.title, kind=body.kind,
                    content=result.answer, citations=json.dumps([asdict(c) for c in result.citations]), tabular=json.dumps(tabular))
                await close_execution(conn, ws, user, execution, 'succeeded', result.duration_ms, result.tokens)
                await audit(conn, ws, user, 'report.created', report['id'])
                return report
    except HTTPException:
        await end_with_error(ws, user, execution, 'failed', started, 'Report request could not be fulfilled.')
        raise
    except ValueError as exc:
        await end_with_error(ws, user, execution, 'failed', started, 'Dataset analysis failed.')
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        await end_with_error(ws, user, execution, 'failed', started, 'Report generation failed.')
        raise HTTPException(502, 'Report generation could not be completed.') from exc


@router.get('/reports/{report_id}/export')
async def report_file(ws: UUID, report_id: UUID, user: User, format: Literal['md', 'pdf', 'csv'] = 'md'):
    async with transaction(user) as conn:
        await member(conn, ws, user)
        item = await require(conn, '''SELECT title,content,citations,tabular FROM reports WHERE workspace_id=:ws AND id=:id''',
                             ws=ws, id=report_id)
    content = item['content']
    citations = item['citations']
    if citations:
        content += '\n\n## Sources\n\n'
        for citation in citations:
            page = f", p. {citation['page']}" if citation['page'] else ''
            content += f"- [{citation['label']}] {citation['title']}{page}\n"
    if format == 'csv' and item['tabular']:
        data = dataset_csv(item['tabular'])
    else:
        data = await asyncio.to_thread(export_report, item['title'], content, format, citations)
    mime = {'md': 'text/markdown', 'pdf': 'application/pdf', 'csv': 'text/csv'}[format]
    return Response(data, media_type=mime, headers={'Content-Disposition': f'attachment; filename="report-{report_id}.{format}"'})


@router.get('/admin')
async def admin(ws: UUID, user: User):
    async with transaction(user) as conn:
        role = await member(conn, ws, user, roles=ADMINS)
        people = await rows(conn, '''SELECT m.user_id,m.role,p.display_name,p.email,p.active FROM workspace_members m
            JOIN profiles p ON p.id=m.user_id WHERE m.workspace_id=:ws ORDER BY m.created_at LIMIT 100''', ws=ws)
        audits = await rows(conn, '''SELECT id,user_id,action,entity_id,details,created_at FROM audit_logs WHERE workspace_id=:ws
            ORDER BY created_at DESC LIMIT 50''', ws=ws)
        reviews = await rows(conn, '''SELECT id,user_id,message_id,rating,comment,created_at FROM feedback WHERE workspace_id=:ws
            ORDER BY created_at DESC LIMIT 50''', ws=ws)
        usage = await rows(conn, '''SELECT user_id,COUNT(*) AS executions,SUM(tokens) AS tokens,
            ROUND(AVG(duration_ms)) AS average_ms FROM usage_logs WHERE workspace_id=:ws
            AND created_at>=now()-interval '30 days' GROUP BY user_id ORDER BY tokens DESC LIMIT 100''', ws=ws)
    config = settings()
    return {'role': role, 'members': people, 'audit_logs': audits, 'feedback': reviews, 'usage': usage,
            'configuration': {'requests_per_minute': config.ai_requests_per_minute, 'daily_token_limit': config.daily_token_limit,
                              'upload_limit_mb': config.max_upload_mb, 'ai_provider': config.ai_provider}}


@router.put('/admin/members/{target}')
async def change_role(ws: UUID, target: UUID, body: Membership, user: User):
    async with transaction(user) as conn:
        role = await member(conn, ws, user, roles=ADMINS)
        if user == target or (role == 'administrator' and body.role == 'administrator'):
            raise HTTPException(403, 'This role change is restricted.')
        existing = await one(conn, 'SELECT role FROM workspace_members WHERE workspace_id=:ws AND user_id=:target', ws=ws, target=target)
        if existing and (existing['role'] == 'owner' or (role == 'administrator' and existing['role'] == 'administrator')):
            raise HTTPException(403, 'This role change is restricted.')
        if existing:
            result = await require(conn, '''UPDATE workspace_members SET role=:role WHERE workspace_id=:ws AND user_id=:target
                RETURNING user_id,role''', ws=ws, target=target, role=body.role)
        else:
            result = await require(conn, '''INSERT INTO workspace_members(workspace_id,user_id,role) VALUES(:ws,:target,:role)
                RETURNING user_id,role''', ws=ws, target=target, role=body.role)
        await audit(conn, ws, user, 'member.role_changed', target, role=body.role)
        return result


@router.delete('/admin/members/{target}', status_code=204)
async def remove_member(ws: UUID, target: UUID, user: User):
    if user == target:
        raise HTTPException(422, 'You cannot remove your own membership.')
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=ADMINS)
        await require(conn, 'DELETE FROM workspace_members WHERE workspace_id=:ws AND user_id=:target RETURNING user_id', ws=ws, target=target)
        await audit(conn, ws, user, 'member.removed', target)


@router.patch('/admin/accounts/{target}')
async def account_status(ws: UUID, target: UUID, active: bool, user: User):
    async with transaction(user) as conn:
        await member(conn, ws, user, roles=ADMINS)
        if user == target or not (await require(conn, 'SELECT platform_admin() AS allowed'))['allowed']:
            raise HTTPException(403, 'Only platform administrators can change account status.')
        result = await require(conn, 'SELECT id,active FROM set_account_status(:target,:active) WHERE id IS NOT NULL',
                               target=target, active=active)
        await audit(conn, ws, user, 'account.status_changed', target, active=active)
        return result
