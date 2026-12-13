from urllib.parse import quote

import httpx
from fastapi import HTTPException

from app.core.config import settings

BUCKET = 'knowledge-documents'


class Storage:
    def __init__(self, client: httpx.AsyncClient):
        config = settings()
        self.client = client
        self.base = f'{config.supabase_url.rstrip("/")}/storage/v1'
        self.key = config.supabase_service_role_key
        if not config.supabase_url or not self.key:
            raise HTTPException(503, 'Live document storage is not configured.')
        self.headers = {'apikey': self.key}
        if not self.key.startswith('sb_secret_'):
            self.headers['Authorization'] = f'Bearer {self.key}'

    async def request(self, method, suffix, **kwargs):
        headers = {**self.headers, **kwargs.pop('headers', {})}
        try:
            result = await self.client.request(method, self.base + suffix, headers=headers, **kwargs)
            result.raise_for_status()
        except httpx.HTTPError as exc:
            raise HTTPException(502, 'Document storage is temporarily unavailable.') from exc
        return result

    async def put(self, path, data, content_type):
        await self.request('POST', f'/object/{BUCKET}/{quote(path, safe="/")}', content=data,
                           headers={'Content-Type': content_type, 'x-upsert': 'false'})

    async def get(self, path):
        result = await self.request('GET', f'/object/authenticated/{BUCKET}/{quote(path, safe="/")}')
        if len(result.content) > settings().max_upload_mb * 1024 * 1024:
            raise HTTPException(413, 'The original document exceeds the active upload limit.')
        return result.content

    async def sign(self, path):
        result = await self.request('POST', f'/object/sign/{BUCKET}/{quote(path, safe="/")}',
                                    json={'expiresIn': 90})
        signed = result.json()['signedURL']
        if not signed.startswith('/object/sign/'):
            raise HTTPException(502, 'Document storage returned an invalid download path.')
        return self.base + signed + '&download'

    async def remove(self, paths):
        if paths:
            await self.request('DELETE', f'/object/{BUCKET}', json={'prefixes': paths})
