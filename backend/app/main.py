import logging
from contextlib import asynccontextmanager
from time import monotonic
from uuid import uuid4

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api import account, chat, demo, documents, insights
from app.core.config import settings
from app.middleware.request_limits import BodyLimit
from app.repositories.db import one, transaction
from app.services.providers import create_provider

log = logging.getLogger('uvicorn.error')
config = settings()


@asynccontextmanager
async def lifespan(app):
    async with httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), trust_env=False) as client:
        app.state.http = client
        app.state.provider = create_provider(config)
        app.state.chat_providers = {
            name: create_provider(config.model_copy(update={'chat_model': name}))
            for name in config.additional_models if name != app.state.provider.model
        }
        yield


app = FastAPI(title='Jebi Knowledge AI', version='1.0.0', lifespan=lifespan)
app.add_middleware(BodyLimit, max_bytes=(config.max_upload_mb + 1) * 1024 * 1024)
app.add_middleware(CORSMiddleware, allow_origins=config.allowed_origins, allow_credentials=False,
                   allow_methods=['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
                   allow_headers=['Authorization', 'Content-Type'], expose_headers=['X-Request-ID'])


@app.middleware('http')
async def request_metadata(request: Request, call_next):
    request.state.request_id = str(uuid4())
    started = monotonic()
    try:
        response = await call_next(request)
    except Exception as error:
        log.error('request_failed request_id=%s error_type=%s', request.state.request_id, type(error).__name__)
        response = failure(request, 500, 'An unexpected server error occurred.')
    response.headers['X-Request-ID'] = request.state.request_id
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers.setdefault('Cache-Control', 'no-store')
    route = request.scope.get('route')
    log.info('request request_id=%s method=%s route=%s status=%s duration_ms=%d', request.state.request_id,
             request.method, getattr(route, 'path', 'unmatched'), response.status_code, (monotonic() - started) * 1000)
    return response


def failure(request, status, message, *, details=None, headers=None):
    body = {'error': {'code': status, 'message': message}, 'detail': message, 'request_id': request.state.request_id}
    if details:
        body['error']['fields'] = details
    return JSONResponse(body, status_code=status, headers=headers)


@app.exception_handler(StarletteHTTPException)
async def http_error(request, error):
    return failure(request, error.status_code, error.detail, headers=error.headers)


@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    details = [{'field': '.'.join(map(str, item['loc'])), 'message': item['msg']} for item in error.errors()]
    return failure(request, 422, 'Check the supplied fields.', details=details)


@app.exception_handler(IntegrityError)
async def conflict(request, error):
    return failure(request, 409, 'The write conflicts with current workspace data.')


@app.exception_handler(SQLAlchemyError)
async def database_error(request, error):
    sqlstate = getattr(getattr(error, 'orig', None), 'sqlstate', None)
    log.warning('database_error request_id=%s error_type=%s sqlstate=%s', request.state.request_id, type(error).__name__, sqlstate)
    return failure(request, 503, 'The live database is temporarily unavailable.')


@app.get('/health')
async def health():
    return {'status': 'ok', 'service': 'Jebi Knowledge AI', 'demo_enabled': config.demo_mode}


@app.get('/ready')
async def ready():
    if not config.database_url:
        if config.demo_mode:
            return {'status': 'ready', 'mode': 'demo'}
        raise HTTPException(503, 'The live database is not configured.')
    if not (config.supabase_url and config.supabase_anon_key and config.supabase_service_role_key):
        raise HTTPException(503, 'Live authentication or storage is not configured.')
    async with transaction() as conn:
        installed = await one(conn, "SELECT to_regclass('knowledge.processing_jobs') IS NOT NULL AS ready")
    if not installed['ready']:
        raise HTTPException(503, 'Apply the database migrations before serving live traffic.')
    return {'status': 'ready', 'mode': 'live'}


for module in (account, chat, documents, insights, demo):
    app.include_router(module.router, prefix='/api/v1')
