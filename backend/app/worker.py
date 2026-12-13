import asyncio
import logging
from uuid import uuid4

import httpx
from sqlalchemy import text

from app.core.config import settings
from app.repositories.db import execute, one, rows, transaction
from app.repositories.retrieval import embeddings
from app.services.ingestion import chunk_sections, extract_text
from app.services.providers import create_provider
from app.services.storage import Storage

logger = logging.getLogger('knowledge.worker')
MAX_ATTEMPTS = 3


async def claim():
    token = uuid4()
    async with transaction() as conn:
        await execute(conn, """WITH exhausted AS (
            UPDATE processing_jobs j SET status='failed',error='Processing retry limit reached.',
                lease_token=NULL,lease_until=NULL WHERE j.status='processing' AND j.lease_until<now() AND j.attempts>=3
            RETURNING document_id
        ) UPDATE documents SET status='failed',error='Processing retry limit reached.'
            WHERE id IN (SELECT document_id FROM exhausted) AND deleted_at IS NULL""")
        job = await one(conn, """WITH next_job AS (
            SELECT j.id FROM processing_jobs j JOIN documents d ON d.id=j.document_id
            WHERE d.deleted_at IS NULL AND j.attempts<3 AND
                ((j.status='queued' AND j.available_at<=now()) OR (j.status='processing' AND j.lease_until<now()))
            ORDER BY j.available_at,j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1
        ) UPDATE processing_jobs j SET status='processing',progress=10,attempts=j.attempts+1,
            lease_until=now()+interval '10 minutes',lease_token=:token,error=NULL
            FROM next_job n,document_versions v,documents d
            WHERE j.id=n.id AND v.id=j.version_id AND d.id=j.document_id
            RETURNING j.id,j.workspace_id,j.document_id,j.version_id,j.attempts,j.lease_token,v.storage_path,d.filename""",
                        token=token)
        if job:
            await execute(conn, "UPDATE documents SET status='processing',error=NULL WHERE id=:id AND deleted_at IS NULL",
                          id=job['document_id'])
        return job


async def progress(job, value):
    async with transaction() as conn:
        await execute(conn, """UPDATE processing_jobs SET progress=:value,lease_until=now()+interval '10 minutes'
            WHERE id=:id AND lease_token=:token""", value=value, id=job['id'], token=job['lease_token'])


async def finish(job, chunks, vectors, model):
    async with transaction() as conn:
        active = await one(conn, """SELECT j.id,d.created_by,d.title FROM processing_jobs j JOIN documents d ON d.id=j.document_id
            WHERE j.id=:id AND j.lease_token=:token AND d.deleted_at IS NULL FOR UPDATE OF j,d""",
            id=job['id'], token=job['lease_token'])
        if not active:
            return
        await execute(conn, 'DELETE FROM document_chunks WHERE version_id=:id', id=job['version_id'])
        await conn.execute(
            text('''INSERT INTO document_chunks(workspace_id,document_id,version_id,ordinal,page,content,embedding,embedding_model)
            VALUES(:ws,:document,:version,:ordinal,:page,:content,CAST(:vector AS vector),:model)'''),
            [{'ws': job['workspace_id'], 'document': job['document_id'], 'version': job['version_id'], 'ordinal': index,
              'page': chunk.page, 'content': chunk.text, 'vector': vector, 'model': model}
             for index, (chunk, vector) in enumerate(zip(chunks, vectors, strict=True))])
        pages = max((chunk.page for chunk in chunks if chunk.page is not None), default=None)
        await execute(conn, "UPDATE documents SET status='ready',error=NULL,pages=:pages WHERE id=:id",
                      pages=pages, id=job['document_id'])
        await execute(conn, """UPDATE processing_jobs SET status='succeeded',progress=100,lease_until=NULL,lease_token=NULL
            WHERE id=:id""", id=job['id'])
        if active['created_by']:
            await execute(conn, '''INSERT INTO notifications(workspace_id,user_id,title,body)
                VALUES(:ws,:user,'Document ready',:title)''', ws=job['workspace_id'],
                          user=active['created_by'], title=active['title'])


async def fail(job, error, permanent=False):
    exhausted = permanent or job['attempts'] >= MAX_ATTEMPTS
    status = 'failed' if exhausted else 'queued'
    async with transaction() as conn:
        changed = await one(conn, """UPDATE processing_jobs SET status=:status,error=:error,lease_token=NULL,lease_until=NULL,
            available_at=now()+CAST(:delay AS integer)*interval '1 second' WHERE id=:id AND lease_token=:token RETURNING id""",
            status=status, error=error, delay=15 * job['attempts'], id=job['id'], token=job['lease_token'])
        if changed:
            await execute(conn, 'UPDATE documents SET status=:status,error=:error WHERE id=:id AND deleted_at IS NULL',
                          status=status, error=error, id=job['document_id'])


async def purge(storage):
    async with transaction() as conn:
        doc = await one(conn, '''SELECT id FROM documents WHERE deleted_at IS NOT NULL
            ORDER BY deleted_at FOR UPDATE SKIP LOCKED LIMIT 1''')
        if doc:
            versions = await rows(conn, 'SELECT storage_path FROM document_versions WHERE document_id=:id', id=doc['id'])
            await storage.remove([item['storage_path'] for item in versions])
            await execute(conn, 'DELETE FROM documents WHERE id=:id', id=doc['id'])


async def process(job, storage, provider):
    config = settings()
    async with asyncio.timeout(540):
        data = await storage.get(job['storage_path'])
        sections = await asyncio.to_thread(extract_text, job['filename'], data)
        chunks = await asyncio.to_thread(chunk_sections, sections, config.chunk_size, config.chunk_overlap)
        if not chunks:
            raise ValueError('No extractable text. Scanned documents may need OCR.')
        if len(chunks) > 4000:
            raise ValueError('The document exceeds the indexed chunk limit.')
        vectors = []
        for start in range(0, len(chunks), 32):
            vectors.extend(await embeddings(provider, job['workspace_id'], [c.text for c in chunks[start:start + 32]], 'document'))
            await progress(job, min(90, 20 + int(70 * len(vectors) / len(chunks))))
        await finish(job, chunks, vectors, provider.embedding_fingerprint)


async def worker_loop(storage, provider):
    while True:
        try:
            await purge(storage)
        except Exception as error:
            logger.warning('Document purge deferred (%s)', type(error).__name__)
        try:
            job = await claim()
            if not job:
                await asyncio.sleep(2)
                continue
            try:
                await process(job, storage, provider)
            except ValueError as error:
                await fail(job, str(error)[:400], permanent=True)
            except Exception as error:
                logger.warning('Document processing deferred (%s)', type(error).__name__)
                await fail(job, 'Processing service is temporarily unavailable.')
        except Exception as error:
            logger.warning('Worker polling deferred (%s)', type(error).__name__)
            await asyncio.sleep(5)


async def main():
    if not settings().database_url:
        raise SystemExit('Set DATABASE_URL before starting the live worker.')
    async with httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), trust_env=False) as client:
        storage = Storage(client)
        provider = create_provider(settings())
        await asyncio.gather(*(worker_loop(storage, provider) for _ in range(settings().worker_concurrency)))


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
