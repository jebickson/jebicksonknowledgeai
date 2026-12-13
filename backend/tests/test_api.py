import json
import os
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app
from app.repositories.db import engine, execute, one, transaction


def test_demo_and_validation():
    with TestClient(app) as client:
        health = client.get('/health')
        assert health.status_code == 200
        assert health.headers['x-request-id']
        assert client.get('/ready').status_code == 200
        assert client.get('/api/v1/me').status_code == 401
        assert client.get('/api/v1/demo/documents').json()['sample'] is True
        search = client.post('/api/v1/demo/search', json={'query': 'mentor'})
        assert search.status_code == 200
        assert search.json()['items'][0]['id'] == 'onboarding'
        bad = client.post('/api/v1/demo/search', json={'query': ''})
        assert bad.status_code == 422
        assert bad.json()['error']['fields'][0]['field'] == 'body.query'
        large = client.post('/api/v1/demo/search', content=b'x' * (129 * 1024))
        assert large.status_code == 413
        assert '/api/v1/workspaces/{ws}/chat/stream' in client.get('/openapi.json').json()['paths']


@pytest.fixture
def live(monkeypatch):
    url = os.environ.get('TEST_DATABASE_URL')
    if not url:
        pytest.skip('TEST_DATABASE_URL requires a disposable migrated Postgres fixture')
    monkeypatch.setenv('DATABASE_URL', url)
    monkeypatch.setenv('SUPABASE_URL', 'https://sample.supabase.invalid')
    monkeypatch.setenv('SUPABASE_ANON_KEY', 'test-publishable')
    monkeypatch.setenv('SUPABASE_SERVICE_ROLE_KEY', 'test-storage-secret')
    settings.cache_clear()
    engine.cache_clear()
    owner, outsider, viewer = uuid4(), uuid4(), uuid4()
    tokens = {'owner': owner, 'outsider': outsider, 'viewer': viewer}
    stored = {}

    def supabase(request):
        route = request.url.path
        if route == '/auth/v1/user':
            principal = tokens.get(request.headers['authorization'].removeprefix('Bearer '))
            return httpx.Response(200, json={'id': str(principal)}) if principal else httpx.Response(401)
        if '/object/sign/' in route:
            return httpx.Response(200, json={'signedURL': '/object/sign/knowledge-documents/test.txt?token=sample'})
        if '/object/authenticated/' in route:
            return httpx.Response(200, content=stored[request.url.path.split('/')[-1]])
        if request.method == 'POST' and '/object/knowledge-documents/' in route:
            stored[request.url.path.split('/')[-1]] = request.content
            return httpx.Response(200, json={})
        return httpx.Response(404)

    async def seed():
        async with transaction() as conn:
            for user in tokens.values():
                await execute(conn, 'INSERT INTO auth.users(id,email) VALUES(:id,:email)', id=user, email=f'{user}@example.invalid')

    async def cleanup():
        async with transaction() as conn:
            for user in tokens.values():
                await execute(conn, 'DELETE FROM workspaces WHERE created_by=:id', id=user)
                await execute(conn, 'DELETE FROM auth.users WHERE id=:id', id=user)
        await engine().dispose()

    with TestClient(app) as client:
        original_client = app.state.http
        app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(supabase))
        try:
            client.portal.call(seed)
            yield client, owner, outsider, viewer, stored
        finally:
            client.portal.call(cleanup)
            client.portal.call(app.state.http.aclose)
            app.state.http = original_client
    engine.cache_clear()
    settings.cache_clear()


def credentials(token):
    return {'Authorization': f'Bearer {token}'}


def bootstrap(client, viewer):
    headers = credentials('owner')
    response = client.post('/api/v1/workspaces', json={'name': 'Knowledge test'}, headers=headers)
    assert response.status_code == 201, response.text
    workspace = response.json()['id']
    root = f'/api/v1/workspaces/{workspace}'
    member = client.put(f'{root}/admin/members/{viewer}', json={'role': 'viewer'}, headers=headers)
    assert member.status_code == 200, member.text
    return root


def test_live_api_permissions_upload_and_keyword(live):
    client, owner, _, viewer, stored = live
    auth = credentials('owner')
    profile = client.get('/api/v1/me', headers=auth)
    assert profile.json()['id'] == str(owner)
    assert client.get('/api/v1/me', headers=credentials('no-such-token')).status_code == 401
    root = bootstrap(client, viewer)
    kb = client.get(f'{root}/knowledge-bases', headers=auth).json()['items'][0]
    assert kb['name'] == 'General'
    for endpoint in ('/documents', '/dashboard', '/conversations', '/reports', '/admin'):
        assert client.get(root + endpoint, headers=credentials('outsider')).status_code == 404
    assert client.get(f'{root}/admin', headers=credentials('viewer')).status_code == 403
    document = {'file': ('handoff.txt', b'All staff attend onboarding and security training.')}
    assert client.post(f'{root}/documents', files=document, headers=credentials('viewer')).status_code == 403
    uploaded = client.post(f'{root}/documents', files=document, data={'category': 'People'}, headers=auth)
    assert uploaded.status_code == 202, uploaded.text
    doc = uploaded.json()['id']
    assert len(stored) == 1
    assert client.post(f'{root}/documents', files=document, headers=auth).status_code == 409
    assert client.get(f'{root}/documents/{doc}/download', headers=credentials('outsider')).status_code == 404
    assert client.get(f'{root}/documents/{doc}/download', headers=credentials('viewer')).json()['url'].startswith('https://sample')
    queued = client.get(f'{root}/documents', headers=auth).json()['items'][0]
    assert queued['status'] == 'queued' and queued['version'] == 1

    async def text_index():
        async with transaction() as conn:
            await execute(conn, """INSERT INTO document_chunks(workspace_id,document_id,version_id,ordinal,content,embedding_model)
                SELECT workspace_id,document_id,id,0,'Onboarding includes security training.','fixture'
                FROM document_versions WHERE document_id=CAST(:doc AS uuid)""", doc=doc)
            await execute(conn, "UPDATE documents SET status='ready' WHERE id=CAST(:doc AS uuid)", doc=doc)

    client.portal.call(text_index)
    search = client.post(f'{root}/search', json={'query': 'security training', 'mode': 'keyword'}, headers=auth)
    assert search.status_code == 200, search.text
    assert search.json()['items'][0]['document_id'] == doc
    dashboard = client.get(f'{root}/dashboard', headers=auth)
    assert dashboard.status_code == 200, dashboard.text
    assert dashboard.json()['metrics']['processed'] == 1
    thread = client.post(f'{root}/conversations', json={'title': 'Private thread'}, headers=auth).json()
    assert client.get(f"{root}/conversations/{thread['id']}", headers=credentials('viewer')).status_code == 404
    assert client.delete(f'{root}/documents/{doc}', headers=auth).status_code == 204
    assert not client.post(f'{root}/search', json={'query': 'security', 'mode': 'keyword'}, headers=auth).json()['items']


def test_worker_vectors_chat_citations_and_report_export(live):
    pytest.importorskip('langgraph')
    from app.services.providers import Generation
    from app.services.storage import Storage
    from app.worker import claim, process

    client, _, _, viewer, _ = live
    auth = credentials('owner')

    async def has_vector():
        async with transaction() as conn:
            return (await one(conn, "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS present"))['present']

    if not client.portal.call(has_vector):
        pytest.skip('The database fixture must have the pgvector extension')
    root = bootstrap(client, viewer)

    class Provider:
        embedding_fingerprint = 'fixture:all:768'
        model = 'fixture'

        async def embed(self, texts, purpose, *, cache_scope):
            return [[1.0] + [0.0] * 767 for _ in texts]

        async def chat(self, system, user, max_tokens, *, stream=False):
            if '"assertions"' in user:
                return Generation('{"supported":[true]}', 20)
            return Generation('{"claims":[{"text":"Complete security training during onboarding.","sources":[1],"section":"Key findings"}]}', 20)

    app.state.provider = Provider()
    upload = client.post(f'{root}/documents', files={'file': ('guide.txt', b'Complete security training during onboarding.')}, headers=auth)
    assert upload.status_code == 202, upload.text

    async def index():
        job = await claim()
        assert str(job['id']) == upload.json()['job_id']
        await process(job, Storage(app.state.http), app.state.provider)

    client.portal.call(index)
    assert client.get(f'{root}/documents', headers=auth).json()['items'][0]['status'] == 'ready'
    hits = client.post(f'{root}/search', json={'query': 'training', 'mode': 'semantic'}, headers=auth).json()['items']
    assert hits[0]['document_id'] == upload.json()['id']
    answer = client.post(f'{root}/chat/stream', json={'question': 'What training is required?', 'mode': 'quick'}, headers=auth)
    assert answer.status_code == 200, answer.text
    packets = [json.loads(line) for line in answer.text.splitlines()]
    assert packets[-1]['type'] == 'done', packets[-1]
    assert packets[-1]['citations'][0]['document_id'] == upload.json()['id']
    thread = client.get(f"{root}/conversations/{packets[0]['conversation_id']}", headers=auth)
    assert thread.json()['messages'][-1]['citations'][0]['label'] == 1
    report = client.post(f'{root}/reports', json={'title': 'Training brief', 'kind': 'summary',
                         'question': 'Summarize security training.'}, headers=auth)
    assert report.status_code == 201, report.text
    pdf = client.get(f"{root}/reports/{report.json()['id']}/export?format=pdf", headers=auth)
    assert pdf.content.startswith(b'%PDF')
