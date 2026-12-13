"""LangChain adapters with controlled model access and dimension-checked embeddings."""

import asyncio
import hashlib
import math
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import partial
from typing import Literal, TypeVar

import httpx

ProviderName = Literal["gemini", "openai"]
EmbeddingPurpose = Literal["query", "document"]
GeminiChat = "gemini-3.5-flash-lite"
GeminiEmbedding = "gemini-embedding-001"
OpenAIChat = "gpt-5.4-mini"
OpenAIEmbedding = "text-embedding-3-small"
T = TypeVar("T")


class ProviderError(RuntimeError):
    """Safe failure to surface to the API without exposing provider details."""


@dataclass(frozen=True, slots=True)
class Generation:
    text: str
    tokens: int


def _visible_text(content: str | list) -> str:
    if isinstance(content, str):
        return content
    return "".join(
        block if isinstance(block, str) else str(block.get("text", ""))
        for block in content
        if isinstance(block, str) or (isinstance(block, dict) and block.get("type") == "text" and not block.get("thought"))
    )


def _retryable(error: Exception) -> bool:
    status = getattr(error, "status_code", None) or getattr(error, "code", None)
    return isinstance(error, (TimeoutError, httpx.TransportError)) or status in {408, 429, 500, 502, 503, 504}


class AIProvider:
    def __init__(
        self,
        name: ProviderName,
        embedding_provider: ProviderName,
        gemini_key: str,
        openai_key: str,
        model: str | None = None,
        embedding_model: str | None = None,
        dimensions: int = 768,
        timeout: int = 30,
        cache_size: int = 2_048,
    ):
        self.name = name
        self.embedding_provider = embedding_provider
        self.model = model or (GeminiChat if name == "gemini" else OpenAIChat)
        self.embedding_model = embedding_model or (GeminiEmbedding if embedding_provider == "gemini" else OpenAIEmbedding)
        self.embedding_fingerprint = f"{embedding_provider}:{self.embedding_model}:{dimensions}"
        self.dimensions = dimensions
        self.timeout = timeout
        self.cache_size = cache_size
        self._keys = {"gemini": gemini_key, "openai": openai_key}
        self._vectors: OrderedDict[tuple[str, EmbeddingPurpose, bytes], tuple[float, ...]] = OrderedDict()
        self._chat_model = None
        self._openai_embedder = None
        self._slots = asyncio.Semaphore(4)

    def _key(self, provider: ProviderName) -> str:
        key = self._keys[provider]
        if not key:
            raise ProviderError(f"Configure the {provider} API key before using live AI features.")
        return key

    async def _with_retry(self, operation: Callable[[], Awaitable[T]]) -> T:
        for attempt in range(2):
            try:
                async with self._slots, asyncio.timeout(self.timeout):
                    return await operation()
            except ProviderError:
                raise
            except Exception as exc:
                if attempt == 1 or not _retryable(exc):
                    raise ProviderError("The AI provider could not complete the request.") from None
            await asyncio.sleep(0.35)
        raise ProviderError("The AI provider could not complete the request.")

    def _chat_client(self):
        if self._chat_model is None:
            if self.name == "gemini":
                from langchain_google_genai import ChatGoogleGenerativeAI

                self._chat_model = ChatGoogleGenerativeAI(
                    model=self.model, google_api_key=self._key("gemini"), timeout=self.timeout,
                    vertexai=False, max_retries=0, include_thoughts=False,
                )
            else:
                from langchain_openai import ChatOpenAI

                self._chat_model = ChatOpenAI(
                    model=self.model, api_key=self._key("openai"), timeout=self.timeout, max_retries=0,
                    base_url="https://api.openai.com/v1", stream_usage=True,
                )
        return self._chat_model

    async def chat(self, system: str, user: str, max_tokens: int, *, stream: bool = False) -> Generation:
        from langchain_core.messages import HumanMessage, SystemMessage
        from langsmith import tracing_context

        messages = [SystemMessage(content=system), HumanMessage(content=user)]

        async def invoke() -> Generation:
            client = self._chat_client()
            if self.name == "gemini":
                model = client.bind(max_output_tokens=max_tokens, response_mime_type="application/json")
            else:
                model = client.bind(max_completion_tokens=max_tokens, response_format={"type": "json_object"})
            if not stream:
                reply = await model.ainvoke(messages)
                return Generation(_visible_text(reply.content), (reply.usage_metadata or {}).get("total_tokens", 0))
            parts = []
            tokens = 0
            async for chunk in model.astream(messages):
                parts.append(_visible_text(chunk.content))
                tokens += (chunk.usage_metadata or {}).get("total_tokens", 0)
            return Generation("".join(parts), tokens)

        with tracing_context(enabled=False):
            return await self._with_retry(invoke)

    async def _embed_batch(self, texts: list[str], purpose: EmbeddingPurpose) -> list[list[float]]:
        if self.embedding_provider == "openai":
            if self._openai_embedder is None:
                from langchain_openai import OpenAIEmbeddings

                self._openai_embedder = OpenAIEmbeddings(
                    model=self.embedding_model, api_key=self._key("openai"), dimensions=self.dimensions,
                    timeout=self.timeout, max_retries=0, base_url="https://api.openai.com/v1",
                )
            return await self._openai_embedder.aembed_documents(texts)

        model = "models/" + self.embedding_model.removeprefix("models/")
        requests = []
        for text in texts:
            request = {"model": model, "outputDimensionality": self.dimensions}
            if model == "models/gemini-embedding-2" or model.startswith("models/gemini-embedding-2-"):
                text = f"task: search result | query: {text}" if purpose == "query" else f"title: none | text: {text}"
            else:
                request["taskType"] = "RETRIEVAL_QUERY" if purpose == "query" else "RETRIEVAL_DOCUMENT"
            request["content"] = {"parts": [{"text": text}]}
            requests.append(request)
        async with httpx.AsyncClient(timeout=self.timeout, trust_env=False) as client:
            response = await client.post(
                f"https://generativelanguage.googleapis.com/v1beta/{model}:batchEmbedContents",
                headers={"x-goog-api-key": self._key("gemini")},
                json={"requests": requests},
            )
            if response.is_error:
                error = ProviderError("The Gemini embedding request failed.")
                if response.status_code in {408, 429, 500, 502, 503, 504}:
                    raise httpx.TransportError("Transient embedding failure")
                raise error
            return [embedding["values"] for embedding in response.json()["embeddings"]]

    async def embed(self, texts: list[str], purpose: EmbeddingPurpose = "document", *, cache_scope: str = "") -> list[list[float]]:
        if purpose not in {"document", "query"}:
            raise ValueError("Invalid embedding purpose.")
        if not texts:
            return []
        keys = [(cache_scope, purpose, hashlib.sha256(value.encode("utf-8")).digest()) for value in texts]
        resolved = {}
        missing = {}
        for key, value in zip(keys, texts, strict=True):
            if key in self._vectors:
                resolved[key] = self._vectors[key]
                self._vectors.move_to_end(key)
            else:
                missing[key] = value

        positions = list(missing)
        for start in range(0, len(positions), 32):
            batch = positions[start:start + 32]
            values = [missing[key] for key in batch]
            vectors = await self._with_retry(partial(self._embed_batch, values, purpose))
            if len(vectors) != len(batch) or any(
                len(vector) != self.dimensions
                or not all(type(value) in {int, float} and math.isfinite(value) for value in vector)
                or not any(vector) for vector in vectors
            ):
                raise ProviderError("The embedding provider returned invalid vectors or mismatched dimensions.")
            for key, vector in zip(batch, vectors, strict=True):
                resolved[key] = self._vectors[key] = tuple(vector)
                self._vectors.move_to_end(key)
            while len(self._vectors) > self.cache_size:
                self._vectors.popitem(last=False)
        return [list(resolved[key]) for key in keys]


def create_provider(settings) -> AIProvider:
    def key(name: str) -> str:
        value = getattr(settings, name, "")
        return value.get_secret_value() if hasattr(value, "get_secret_value") else (value or "")

    chat = getattr(settings, "ai_provider", None) or "gemini"
    embeddings = getattr(settings, "embedding_provider", None) or chat
    if chat not in {"gemini", "openai"} or embeddings not in {"gemini", "openai"}:
        raise ValueError("AI and embedding providers must be gemini or openai.")
    return AIProvider(
        chat, embeddings, key("gemini_api_key"), key("openai_api_key"),
        getattr(settings, "chat_model", None), getattr(settings, "embedding_model", None),
        getattr(settings, "embedding_dimensions", 768), getattr(settings, "ai_timeout_seconds", 30),
    )
