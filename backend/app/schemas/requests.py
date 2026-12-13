from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


class Name(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator('name', mode='before')
    @classmethod
    def strip_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class KnowledgeBase(Name):
    description: str = Field('', max_length=500)


class Profile(BaseModel):
    display_name: str = Field(min_length=1, max_length=120)


class Preferences(BaseModel):
    preferences: dict

    @field_validator('preferences')
    @classmethod
    def limit_preferences(cls, value):
        import json
        if len(json.dumps(value)) > 8192:
            raise ValueError('Preferences are too large.')
        return value


class Title(BaseModel):
    title: str = Field(min_length=1, max_length=140)


class Filters(BaseModel):
    document_ids: list[UUID] = Field(default_factory=list, max_length=30)
    knowledge_base_id: UUID | None = None
    category: str | None = Field(None, max_length=80)
    date_from: date | None = None
    date_to: date | None = None


class Search(Filters):
    query: str = Field(min_length=2, max_length=2000)
    mode: Literal['keyword', 'semantic', 'hybrid'] = 'hybrid'


class Chat(Filters):
    question: str = Field(min_length=2, max_length=8000)
    mode: str = Field('quick', max_length=40)
    model: str | None = Field(None, max_length=100)
    conversation_id: UUID | None = None


class Report(Chat):
    title: str = Field(min_length=1, max_length=140)
    kind: Literal['summary', 'research', 'comparison', 'dataset'] = 'research'


class Dataset(BaseModel):
    document_id: UUID
    sheet: str | None = Field(None, max_length=100)
    group_by: str | None = Field(None, max_length=100)
    metric: str | None = Field(None, max_length=100)
    date_column: str | None = Field(None, max_length=100)


class Rating(BaseModel):
    message_id: UUID
    rating: Literal[-1, 1]
    comment: str = Field('', max_length=2000)


class Membership(BaseModel):
    role: Literal['administrator', 'member', 'viewer']


class Metadata(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    category: str | None = Field(None, max_length=80)
    tags: list[str] | None = Field(None, max_length=20)
    knowledge_base_id: UUID | None = None
