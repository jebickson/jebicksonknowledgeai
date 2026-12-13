from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse


class BodyLimit:
    def __init__(self, app, max_bytes):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return
        headers = dict(scope['headers'])
        multipart = headers.get(b'content-type', b'').startswith(b'multipart/form-data')
        limit = self.max_bytes if multipart else 128 * 1024
        declared = headers.get(b'content-length', b'')
        if declared.isdigit() and (len(declared) >= 10 or int(declared) > limit):
            state = scope.get('state', {})
            message = 'The request body exceeds the size limit.'
            response = JSONResponse({'error': {'code': 413, 'message': message}, 'detail': message,
                                     'request_id': state.get('request_id')}, status_code=413)
            await response(scope, receive, send)
            return
        total = 0

        async def capped_receive():
            nonlocal total
            message = await receive()
            total += len(message.get('body', b''))
            if total > limit:
                raise HTTPException(413, 'The request body exceeds the size limit.')
            return message

        await self.app(scope, capped_receive, send)
