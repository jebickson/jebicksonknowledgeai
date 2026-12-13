import asyncio
import io
import json
import zipfile
from types import SimpleNamespace

import httpx
import pytest

from app.agents.workflow import INSUFFICIENT, Evidence, run_workflow, select_route, validate_citations
from app.services.datasets import analyze_dataset
from app.services.ingestion import DocumentError, chunk_sections, extract_text, validate_upload
from app.services.providers import AIProvider, Generation, ProviderError, create_provider
from app.services.reports import dataset_csv, export_report


def _pdf() -> bytes:
    from reportlab.pdfgen import canvas

    output = io.BytesIO()
    source = canvas.Canvas(output)
    source.drawString(60, 700, "Single sign-on is required.")
    source.showPage()
    source.drawString(60, 700, "Approval takes two days.")
    source.save()
    return output.getvalue()


def _docx() -> bytes:
    from docx import Document

    output = io.BytesIO()
    source = Document()
    source.add_paragraph("Access requires a manager's approval.")
    table = source.add_table(rows=2, cols=2)
    for row, values in zip(table.rows, [("Region", "Sales"), ("West", "12")], strict=True):
        for cell, value in zip(row.cells, values, strict=True):
            cell.text = value
    source.save(output)
    return output.getvalue()


def _xlsx() -> bytes:
    from openpyxl import Workbook

    output = io.BytesIO()
    book = Workbook()
    sheet = book.active
    sheet.title = "Forecast"
    sheet.append(["Group", "Value", "Month"])
    sheet.append(["A", 20, "2026-04-01"])
    sheet.append(["B", 30, "2026-05-01"])
    book.save(output)
    return output.getvalue()


def _source(number: int = 1) -> Evidence:
    return Evidence(str(number), "doc", "Access handbook", "Single sign-on is required.", page=2, score=0.87)


async def _retrieve() -> list[Evidence]:
    return [_source()]


class TestProvider:
    __test__ = False

    def __init__(self, responses):
        self.responses = iter(responses)
        self.requests = []

    async def chat(self, system, user, max_tokens, *, stream=False):
        self.requests.append((system, json.loads(user), max_tokens, stream))
        response = next(self.responses)
        if isinstance(response, Exception):
            raise response
        return Generation(json.dumps(response), 20)


@pytest.mark.parametrize("name,content,wanted,location", [
    ("policy.md", lambda: b"# Guidance\r\n\r\nRequire   approval.", "Require approval.", None),
    ("policy.txt", lambda: b"Require\tapproval.", "Require approval.", None),
    ("table.csv", lambda: b"Region,Amount\nWest,12\n", "Region: West", "CSV"),
    ("forecast.xlsx", _xlsx, "Value: 20", "Forecast"),
    ("policy.docx", _docx, "Region: West", "Table 1"),
    ("policy.pdf", _pdf, "Single sign-on is required.", None),
])
def test_extracts_supported_formats(name, content, wanted, location):
    sections = extract_text(name, content())
    assert any(wanted in section.text and section.location == location for section in sections)


def test_preserves_pdf_pages_through_chunking():
    chunks = chunk_sections(extract_text("policy.pdf", _pdf()))
    assert [chunk.page for chunk in chunks] == [1, 2]


def test_chunks_respect_limits_with_overlapping_content():
    content = " ".join(f"Paragraph {number} reports active work." for number in range(50)).encode()
    chunks = chunk_sections(extract_text("test.txt", content), size=160, overlap=20)
    assert len(chunks) > 5
    assert all(0 < len(chunk.text) <= 160 for chunk in chunks)
    assert chunks[0].text.endswith(chunks[1].text[:12].split()[0]) or chunks[1].text[:12] in chunks[0].text


def test_rejects_mismatched_binary_empty_and_oversized_uploads():
    with pytest.raises(DocumentError, match="PDF header"):
        validate_upload("bad.pdf", b"not a pdf", 100)
    with pytest.raises(DocumentError, match="binary"):
        validate_upload("bad.txt", b"\x00", 100)
    with pytest.raises(DocumentError, match="size limit"):
        validate_upload("big.md", b"abc", 2)
    with pytest.raises(DocumentError, match="extractable text"):
        extract_text("blank.txt", b" \n ")


def test_does_not_accept_an_arbitrary_zip_with_an_office_extension():
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("unrelated.xml", "<note />")
    with pytest.raises(DocumentError, match="Office document extension"):
        validate_upload("bad.docx", output.getvalue(), 10_000)


@pytest.mark.parametrize("question,mode,route", [
    ("What is SSO?", "auto", "quick"),
    ("Compare team roles", "auto", "research"),
    ("Show correlation", "Document Analysis", "analysis"),
    ("What happened?", "Multi-Agent Mode", "multi_agent"),
    ("Summarize the handbook", "auto", "summary"),
    ("Create an executive brief", "auto", "report"),
    ("Summarize this dataset", "dataset", "dataset"),
])
def test_agent_routing(question, mode, route):
    assert select_route(question, mode) == route


def test_citation_validation_rejects_foreign_and_boolean_ids():
    assert validate_citations([{"text": "no support", "sources": [2]}], [_source()]) == []
    assert validate_citations([{"text": "no support", "sources": [True]}], [_source()]) == []
    claims = validate_citations([{"text": "Sign-on is required [81]", "sources": [1, 1]}], [_source()])
    assert claims == [{"text": "Sign-on is required", "sources": [1], "section": ""}]


@pytest.mark.asyncio
async def test_quick_workflow_streams_only_verified_text_and_sources():
    provider = TestProvider([{"claims": [{"text": "Single sign-on is required.", "sources": [1]}]}, {"supported": [True]}])
    events, parts = [], []

    async def event_callback(event):
        events.append(event)

    async def token_callback(token):
        assert events[-1].agent == "verification"
        parts.append(token)

    result = await run_workflow("Is SSO required?", "quick", _retrieve, provider, on_event=event_callback, on_token=token_callback)
    assert "".join(parts) == result.answer == "Single sign-on is required. [1]"
    assert result.citations[0].page == 2
    assert result.tokens == 40
    assert [event.agent for event in events if event.status == "succeeded"] == ["supervisor", "retrieval", "response", "verification"]
    assert provider.requests[0][3] is True


@pytest.mark.asyncio
async def test_workflow_rejects_unsupported_claims_after_one_revision():
    provider = TestProvider([
        {"claims": [{"text": "MFA is optional", "sources": [1]}]}, {"supported": [False]},
        {"claims": [{"text": "MFA is optional", "sources": [1]}]}, {"supported": [False]},
    ])
    result = await run_workflow("Is MFA required?", "quick", _retrieve, provider)
    assert result.answer == INSUFFICIENT and not result.citations
    assert len(provider.requests) == 4


@pytest.mark.asyncio
async def test_workflow_runs_selected_multi_agent_specialists():
    provider = TestProvider([
        {"notes": "Source 1 indicates a sign-on requirement."}, {"notes": "There are no measured statistics."},
        {"notes": "Summarize the requirement."},
        {"claims": [{"text": "Single sign-on is required.", "sources": [1]}]}, {"supported": [True]},
    ])
    result = await run_workflow("Investigate login requirements", "multi_agent", _retrieve, provider)
    agents = [event.agent for event in result.events if event.status == "succeeded"]
    assert agents == ["supervisor", "retrieval", "research", "analysis", "summary", "response", "verification"]


@pytest.mark.asyncio
async def test_workflow_cites_calculated_dataset_evidence():
    async def dataset():
        return {"document_id": "doc", "rows": 100, "columns": [{"name": "Revenue", "sum": 3_000}]}

    provider = TestProvider([
        {"notes": "Calculated values are available."}, {"notes": "Provide an executive summary."},
        {"claims": [{"text": "The dataset has 100 rows.", "sources": [2], "section": "Key findings"}]},
        {"supported": [True]},
    ])
    result = await run_workflow("Make a dataset report", "dataset", _retrieve, provider, analysis=dataset)
    assert result.route == "dataset"
    assert len(result.citations) == 1
    assert result.citations[0].document_id == "doc"
    assert result.citations[0].location == "Calculated dataset statistics"
    assert "100 rows. [2]" in result.answer


@pytest.mark.asyncio
async def test_workflow_skips_provider_without_evidence():
    async def empty():
        return []

    provider = TestProvider([])
    result = await run_workflow("Write a report", "auto", empty, provider)
    assert result.answer == INSUFFICIENT
    assert provider.requests == []


@pytest.mark.asyncio
async def test_workflow_has_labeled_extractive_fallback_during_provider_failure():
    provider = TestProvider([ProviderError("unavailable")])
    result = await run_workflow("Is SSO required?", "quick", _retrieve, provider)
    assert "I couldn’t verify a generated answer" in result.answer
    assert result.citations[0].label == 1
    assert any(event.agent == "response" and event.status == "failed" for event in result.events)


@pytest.mark.asyncio
async def test_workflow_cancellation_stops_retrieval():
    active = asyncio.Event()
    observed = []

    async def retriever():
        active.set()
        await asyncio.sleep(30)
        return []

    async def callback(event):
        observed.append(event)

    task = asyncio.create_task(run_workflow("Question", "quick", retriever, TestProvider([]), on_event=callback))
    await active.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert observed[-1].status == "cancelled"


@pytest.mark.asyncio
async def test_provider_embedding_cache_keys_include_purpose_and_validate_dimensions(monkeypatch):
    provider = AIProvider("gemini", "gemini", "", "", dimensions=2)
    invocations = []

    async def fake_embed(values, purpose):
        invocations.append((values, purpose))
        return [[1.0, 2.0] for _ in values]

    monkeypatch.setattr(provider, "_embed_batch", fake_embed)
    assert await provider.embed(["A", "A"]) == [[1.0, 2.0], [1.0, 2.0]]
    assert await provider.embed(["A"]) == [[1.0, 2.0]]
    await provider.embed(["A"], "query")
    await provider.embed(["A"], "query", cache_scope="another-workspace")
    assert invocations == [(["A"], "document"), (["A"], "query"), (["A"], "query")]

    async def wrong_dim(values, purpose):
        return [[1.0]]

    monkeypatch.setattr(provider, "_embed_batch", wrong_dim)
    with pytest.raises(ProviderError, match="mismatched dimensions"):
        await provider.embed(["B"])


@pytest.mark.asyncio
@pytest.mark.parametrize("model", ["gemini-embedding-001", "gemini-embedding-2"])
async def test_gemini_embedding_request_uses_retrieval_task_and_sized_batch(monkeypatch, model):
    original_client = httpx.AsyncClient

    def handle(request):
        assert request.url.path.endswith(f"/{model}:batchEmbedContents")
        requested, = json.loads(request.content)["requests"]
        assert requested["outputDimensionality"] == 2
        text = requested["content"]["parts"][0]["text"]
        if model == "gemini-embedding-001":
            assert requested["taskType"] == "RETRIEVAL_QUERY" and text == "onboarding"
        else:
            assert "taskType" not in requested and text == "task: search result | query: onboarding"
        return httpx.Response(200, json={"embeddings": [{"values": [1.0, 2.0]}]})

    def mock_client(**options):
        return original_client(transport=httpx.MockTransport(handle), **options)

    monkeypatch.setattr(httpx, "AsyncClient", mock_client)
    provider = AIProvider("gemini", "gemini", "test-key", "", embedding_model=model, dimensions=2)
    assert await provider.embed(["onboarding"], purpose="query") == [[1.0, 2.0]]


def test_provider_selection_is_independent_of_chat_model():
    provider = create_provider(SimpleNamespace(ai_provider="openai", embedding_provider="gemini"))
    assert provider.name == "openai" and provider.model == "gpt-5.4-mini"
    assert provider.embedding_fingerprint == "gemini:gemini-embedding-001:768"


def test_tabular_summary_aggregations_and_correlation():
    data = b"Group,Value,Cost,Month\nA,2,1,2026-01-03\nA,4,2,2026-01-20\nB,6,3,2026-03-14\nB,,4,2026-03-15\n"
    result = analyze_dataset("numbers.csv", data, group_by="Group", value_column="Value")
    assert result["rows"] == 4 and result["missing_values"] == 1
    value_stats = next(column for column in result["columns"] if column["name"] == "Value")
    assert value_stats["mean"] == 4 and value_stats["sum"] == 12
    assert result["grouped"] == [
        {"group": "A", "count": 2, "sum": 6, "mean": 3}, {"group": "B", "count": 2, "sum": 6, "mean": 6},
    ]
    assert result["trend"][0] == {"period": "2026-01", "count": 2, "value": 6}
    assert result["correlations"][0]["coefficient"] == 1
    assert analyze_dataset("numbers.csv", data, question="What is the average Cost by Group?")["grouped"][0]["mean"] == 1.5
    assert analyze_dataset("forecast.xlsx", _xlsx(), sheet="Forecast")["rows"] == 2


def test_reports_export_valid_pdf_markdown_and_formula_safe_csv():
    assert export_report("Report", "A result [1].", "md").startswith(b"# Report\n")
    assert export_report("Report", "## Finding\n\nA < B.", "pdf").startswith(b"%PDF-")
    assert dataset_csv({"preview": [{"Column": "=1+2"}]}, "preview").decode("utf-8-sig") == "Column\r\n'=1+2\r\n"
