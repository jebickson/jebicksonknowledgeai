import re

from fastapi import APIRouter, HTTPException

from app.core.config import settings
from app.schemas.requests import Search

router = APIRouter(prefix='/demo', tags=['public demo'])
SAMPLE = (
    {'id': 'onboarding', 'title': 'New Hire Onboarding', 'page': 1,
     'excerpt': 'During the first week, new hires complete security training, meet their mentor, and request access through IT.'},
    {'id': 'security', 'title': 'Information Security', 'page': 1,
     'excerpt': 'Enable multi-factor authentication for all work accounts. Report suspicious messages to the security team.'},
    {'id': 'operations', 'title': 'Service Operations Handbook', 'page': 2,
     'excerpt': 'A priority-one incident requires immediate triage, an incident lead, and a status update every 30 minutes.'},
)


def public():
    if not settings().demo_mode:
        raise HTTPException(404, 'Public demo is disabled.')


@router.get('/documents')
async def documents():
    public()
    return {'sample': True, 'items': SAMPLE}


@router.post('/search')
async def search(body: Search):
    public()
    terms = set(re.findall(r'[a-z0-9]+', body.query.casefold())) - {'what', 'how', 'when', 'where', 'the', 'and', 'for', 'are', 'our'}
    results = []
    for document in SAMPLE:
        matches = terms & set(re.findall(r'[a-z0-9]+', (document['title'] + ' ' + document['excerpt']).casefold()))
        if matches:
            results.append({**document, 'score': round(len(matches) / len(terms), 4)})
    return {'sample': True, 'method': 'keyword overlap', 'items': sorted(results, key=lambda d: -d['score'])}
