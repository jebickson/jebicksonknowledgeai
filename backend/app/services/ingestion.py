"""Bounded extraction of text and source locations from supported documents."""

import csv
import io
import re
import unicodedata
import zipfile
from dataclasses import dataclass
from pathlib import Path

ALLOWED_EXTENSIONS = {"pdf", "docx", "txt", "md", "markdown", "csv", "xlsx"}
MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
MAX_ARCHIVE_FILES = 2_000
MAX_TEXT_CHARS = 3_000_000
MAX_PDF_PAGES = 1_000
MAX_TABLE_ROWS = 20_000
MAX_TABLE_COLUMNS = 128


class DocumentError(ValueError):
    """An uploaded file could not be safely processed."""


@dataclass(frozen=True, slots=True)
class TextSection:
    text: str
    page: int | None = None
    location: str | None = None


TextChunk = TextSection


def _decode_text(data: bytes) -> str:
    try:
        value = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise DocumentError("Save text files as UTF-8 before uploading.") from exc
    if "\x00" in value:
        raise DocumentError("The file contains binary data.")
    return value


def _check_archive(extension: str, data: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            expected = {"[Content_Types].xml", "word/document.xml" if extension == "docx" else "xl/workbook.xml"}
            if len(entries) > MAX_ARCHIVE_FILES or sum(entry.file_size for entry in entries) > MAX_ARCHIVE_BYTES:
                raise DocumentError("The expanded Office document exceeds processing limits.")
            if len({entry.filename for entry in entries}) != len(entries) or not expected.issubset(archive.namelist()):
                raise DocumentError("The file does not match its Office document extension.")
            if any(entry.flag_bits & 1 for entry in entries):
                raise DocumentError("Password-protected Office files are unsupported.")
    except zipfile.BadZipFile as exc:
        raise DocumentError("The Office document is invalid.") from exc


def validate_upload(filename: str, data: bytes, max_bytes: int) -> str:
    extension = Path(filename).suffix.removeprefix(".").lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise DocumentError("Choose a PDF, DOCX, TXT, Markdown, CSV, or XLSX file.")
    if not data or len(data) > max_bytes:
        raise DocumentError("The file is empty or exceeds the upload size limit.")
    if extension == "pdf":
        if not data.startswith(b"%PDF-"):
            raise DocumentError("The file does not contain a PDF header.")
    elif extension in {"docx", "xlsx"}:
        _check_archive(extension, data)
    else:
        _decode_text(data)
    return extension


def normalize_text(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(char for char in text if char in "\n\t" or unicodedata.category(char) not in {"Cc", "Cf", "Cs"})
    lines = (re.sub(r"[^\S\n]+", " ", line).strip() for line in text.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _table_sections(rows, location: str):
    header = None
    for number, row in enumerate(rows, start=1):
        if number > MAX_TABLE_ROWS + 1 or len(row) > MAX_TABLE_COLUMNS:
            raise DocumentError("The spreadsheet exceeds processing limits.")
        cells = ["" if item is None else str(item).strip() for item in row]
        if not any(cells):
            continue
        if header is None:
            header = cells
            yield TextSection("Columns: " + ", ".join(cells), location=location)
            continue
        values = [
            f"{(header[index] if index < len(header) else '') or f'Column {index + 1}'}: {item}"
            for index, item in enumerate(cells)
            if item
        ]
        yield TextSection(f"Row {number}: " + " | ".join(values), location=location)


def _raw_sections(extension: str, data: bytes):
    if extension == "pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data), strict=False)
        if reader.is_encrypted:
            raise DocumentError("Password-protected PDFs are unsupported.")
        if len(reader.pages) > MAX_PDF_PAGES:
            raise DocumentError("The PDF exceeds the page limit.")
        for number, page in enumerate(reader.pages, start=1):
            yield TextSection(page.extract_text() or "", page=number)
    elif extension == "docx":
        from docx import Document

        document = Document(io.BytesIO(data))
        yield TextSection("\n\n".join(paragraph.text for paragraph in document.paragraphs))
        for number, table in enumerate(document.tables, start=1):
            rows = ([cell.text for cell in row.cells] for row in table.rows)
            yield from _table_sections(rows, f"Table {number}")
    elif extension == "xlsx":
        from openpyxl import load_workbook

        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in workbook.worksheets:
                if (sheet.max_row or 0) > MAX_TABLE_ROWS + 1 or (sheet.max_column or 0) > MAX_TABLE_COLUMNS:
                    raise DocumentError("The spreadsheet exceeds processing limits.")
                sheet.reset_dimensions()
                yield from _table_sections(sheet.values, sheet.title)
        finally:
            workbook.close()
    elif extension == "csv":
        yield from _table_sections(csv.reader(io.StringIO(_decode_text(data), newline=""), strict=True), "CSV")
    else:
        yield TextSection(_decode_text(data))


def extract_text(filename: str, data: bytes) -> list[TextSection]:
    extension = validate_upload(filename, data, len(data))
    sections = []
    characters = 0
    try:
        for section in _raw_sections(extension, data):
            cleaned = normalize_text(section.text)
            characters += len(cleaned)
            if characters > MAX_TEXT_CHARS:
                raise DocumentError("The document exceeds the extracted text limit.")
            if cleaned:
                # Keep consecutive table rows together to retain context and limit embedding calls.
                previous = sections[-1] if sections else None
                if section.location and previous and previous.location == section.location and len(previous.text) + len(cleaned) < 1_000:
                    sections[-1] = TextSection(previous.text + "\n" + cleaned, previous.page, previous.location)
                else:
                    sections.append(TextSection(cleaned, section.page, section.location))
    except (DocumentError, ImportError):
        raise
    except Exception as exc:
        raise DocumentError("The document is damaged or uses an unsupported format.") from exc
    if not sections:
        raise DocumentError("No extractable text was found. Scanned PDFs require OCR before upload.")
    return sections


def chunk_sections(sections: list[TextSection], size: int = 1_200, overlap: int = 180) -> list[TextChunk]:
    if size < 100 or not 0 <= overlap < size / 2:
        raise ValueError("Use a chunk size of at least 100 and an overlap of less than half that size.")
    chunks = []
    for section in sections:
        start = 0
        while start < len(section.text):
            end = min(start + size, len(section.text))
            if end < len(section.text):
                for separator in ("\n\n", "\n", ". ", " "):
                    boundary = section.text.rfind(separator, start + size // 2, end)
                    if boundary >= 0:
                        end = boundary + len(separator)
                        break
            text = section.text[start:end].strip()
            if text:
                chunks.append(TextChunk(text, section.page, section.location))
            if end == len(section.text):
                break
            start = end - overlap
    return chunks
