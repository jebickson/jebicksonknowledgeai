from functools import lru_cache
from re import fullmatch
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file='.env', extra='ignore', env_ignore_empty=True)

    app_env: Literal['development', 'test', 'production'] = 'development'
    database_url: str = ''
    supabase_url: str = ''
    supabase_anon_key: str = ''
    supabase_service_role_key: str = ''
    gemini_api_key: str = ''
    openai_api_key: str = ''
    ai_provider: Literal['gemini', 'openai'] = 'gemini'
    embedding_provider: Literal['gemini', 'openai'] | None = None
    chat_model: str | None = None
    chat_model_options: str = ''
    embedding_model: str | None = None
    embedding_dimensions: Literal[768] = 768
    frontend_url: str = 'http://localhost:3000'
    cors_origins: str = 'http://localhost:3000'
    max_upload_mb: int = Field(20, ge=1, le=50)
    demo_mode: bool = True
    chunk_size: int = Field(1200, ge=300, le=4000)
    chunk_overlap: int = Field(180, ge=0, le=1000)
    worker_concurrency: int = Field(2, ge=1, le=8)
    ai_timeout_seconds: int = Field(75, ge=5, le=180)
    token_budget: int = Field(12000, ge=2000, le=100000)
    ai_requests_per_minute: int = Field(8, ge=1, le=120)
    daily_token_limit: int = Field(100000, ge=1000)
    vector_min_score: float = Field(0.35, ge=0, le=1)

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip().rstrip('/') for origin in self.cors_origins.split(',') if origin.strip()]

    @property
    def additional_models(self) -> list[str]:
        return list(dict.fromkeys(model.strip() for model in self.chat_model_options.split(',') if model.strip()))

    @model_validator(mode='after')
    def validate_settings(self):
        if self.chunk_overlap * 2 >= self.chunk_size:
            raise ValueError('CHUNK_OVERLAP must be smaller than half of CHUNK_SIZE')
        if len(self.additional_models) > 5 or any(not fullmatch(r'[A-Za-z0-9_.-]{1,100}', model) for model in self.additional_models):
            raise ValueError('CHAT_MODEL_OPTIONS must contain up to five provider model IDs')
        if any(not origin.startswith(('https://', 'http://')) or '*' in origin for origin in self.allowed_origins):
            raise ValueError('CORS_ORIGINS must contain explicit HTTP(S) origins')
        if self.app_env == 'production' and self.supabase_url and not self.supabase_url.startswith('https://'):
            raise ValueError('Production Supabase requires HTTPS')
        return self


@lru_cache
def settings() -> Settings:
    return Settings()
