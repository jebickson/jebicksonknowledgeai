import hashlib
from collections import defaultdict

from app.core.config import settings
from app.repositories.db import execute, rows, transaction
from app.services.providers import ProviderError


def cache_key(provider, purpose, value):
    return hashlib.sha256(f'{provider.embedding_fingerprint}:{purpose}:{value}'.encode()).hexdigest()


def vector_text(values):
    return '[' + ','.join(str(number) for number in values) + ']'


async def embeddings(provider, workspace, texts, purpose, user=None):
    keys = [cache_key(provider, purpose, value) for value in texts]
    async with transaction(user) as conn:
        cached = await rows(conn, '''SELECT cache_key,CAST(embedding AS text) AS embedding FROM embedding_cache
            WHERE workspace_id=:ws AND cache_key=ANY(CAST(:keys AS text[]))''', ws=workspace, keys=keys)
    vectors = {item['cache_key']: item['embedding'] for item in cached}
    missing = {key: value for key, value in zip(keys, texts, strict=True) if key not in vectors}
    if missing:
        generated = await provider.embed(list(missing.values()), purpose=purpose, cache_scope=str(workspace))
        new_vectors = dict(zip(missing, map(vector_text, generated), strict=True))
        async with transaction(user) as conn:
            for key, vector in new_vectors.items():
                await execute(conn, '''INSERT INTO embedding_cache(workspace_id,cache_key,embedding)
                    VALUES(:ws,:key,CAST(:vec AS vector)) ON CONFLICT(workspace_id,cache_key) DO NOTHING''',
                              ws=workspace, key=key, vec=vector)
        vectors.update(new_vectors)
    return [vectors[key] for key in keys]


BASE = '''FROM document_chunks c JOIN documents d ON d.id=c.document_id
    WHERE c.workspace_id=:ws AND d.status='ready' AND d.deleted_at IS NULL
    AND c.version_id=(SELECT v.id FROM document_versions v WHERE v.document_id=d.id ORDER BY v.version DESC LIMIT 1)
    AND (CAST(:kb AS uuid) IS NULL OR d.knowledge_base_id=:kb)
    AND (CAST(:all_docs AS boolean) OR d.id=ANY(CAST(:docs AS uuid[])))
    AND (CAST(:category AS text) IS NULL OR d.category=:category)
    AND (CAST(:from_date AS date) IS NULL OR d.created_at>=:from_date)
    AND (CAST(:to_date AS date) IS NULL OR d.created_at<CAST(:to_date AS date)+1)
'''
FIELDS = 'c.id AS chunk_id,d.id AS document_id,d.title,c.page,c.content AS excerpt'


def fuse(rankings, limit):
    scores = defaultdict(float)
    items = {}
    for ranking in rankings:
        for index, item in enumerate(ranking, 1):
            key = item['chunk_id']
            items[key] = item
            scores[key] += 1 / (60 + index)
    selected = sorted(scores, key=lambda key: (-scores[key], str(key)))[:limit]
    return [{**items[key], 'score': round(scores[key] / (len(rankings) / 61), 4)} for key in selected]


async def retrieve(provider, workspace, user, query, filters, mode='hybrid', limit=12):
    parameters = {'ws': workspace, 'kb': filters.knowledge_base_id, 'docs': filters.document_ids,
                  'all_docs': not filters.document_ids, 'category': filters.category,
                  'from_date': filters.date_from, 'to_date': filters.date_to, 'q': query, 'candidates': max(40, limit)}
    vector = None
    if mode != 'keyword':
        try:
            vector, = await embeddings(provider, workspace, [query], 'query', user)
        except ProviderError:
            if mode == 'semantic':
                raise
    semantic = []
    keyword = []
    async with transaction(user) as conn:
        if vector:
            await execute(conn, 'SET LOCAL hnsw.iterative_scan = relaxed_order')
            semantic = await rows(conn, f'''SELECT {FIELDS},1-(c.embedding <=> CAST(:vector AS vector)) AS score
                {BASE} AND c.embedding IS NOT NULL AND c.embedding_model=:model
                ORDER BY c.embedding <=> CAST(:vector AS vector) LIMIT :candidates''',
                **parameters, vector=vector, model=provider.embedding_fingerprint)
            semantic = sorted((item for item in semantic if item['score'] >= settings().vector_min_score),
                              key=lambda item: -item['score'])
        if mode != 'semantic':
            keyword = await rows(conn, f'''SELECT {FIELDS},
                ts_rank_cd(c.search_vector,websearch_to_tsquery('english',:q),32) AS score
                {BASE} AND c.search_vector @@ websearch_to_tsquery('english',:q)
                ORDER BY score DESC,c.id LIMIT :candidates''', **parameters)
    if mode == 'hybrid' and vector:
        return fuse([semantic, keyword], limit)
    return (semantic if mode == 'semantic' else keyword)[:limit]
