"""Markdown, PDF, and spreadsheet-safe CSV report exports."""

import csv
import io
import re
from collections.abc import Mapping, Sequence
from xml.sax.saxutils import escape


def _safe_cell(value):
    if isinstance(value, str) and (value.startswith(("\t", "\r", "\n")) or value.lstrip().startswith(("=", "+", "-", "@"))):
        return "'" + value
    return value


def _csv_bytes(rows: Sequence[Mapping]) -> bytes:
    columns = list(dict.fromkeys(column for row in rows for column in row))
    output = io.StringIO(newline="")
    if columns:
        writer = csv.writer(output)
        writer.writerow([_safe_cell(column) for column in columns])
        writer.writerows([_safe_cell(row.get(column)) for column in columns] for row in rows)
    return output.getvalue().encode("utf-8-sig")


def dataset_csv(result: dict, table: str = "columns") -> bytes:
    if table not in {"columns", "grouped", "trend", "correlations", "preview"}:
        raise ValueError("Unknown dataset export table.")
    return _csv_bytes(result.get(table, []))


def _pdf(title: str, markdown: str) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    output = io.BytesIO()
    document = SimpleDocTemplate(output, title=title, author="Jebi Knowledge AI", pagesize=A4,
                                 leftMargin=21 * mm, rightMargin=21 * mm, topMargin=22 * mm, bottomMargin=22 * mm)
    styles = getSampleStyleSheet()
    styles["Title"].textColor = colors.HexColor("#172D3A")
    styles["Heading2"].textColor = colors.HexColor("#16685D")
    styles["BodyText"].fontSize = 10
    styles["BodyText"].leading = 15
    story = [Paragraph(escape(title), styles["Title"]), Spacer(1, 6 * mm)]
    for line in markdown.splitlines():
        line = "".join(char for char in line if char >= " " or char == "\t")
        if not line.strip():
            story.append(Spacer(1, 2.5 * mm))
        elif line.startswith("#"):
            story.append(Paragraph(escape(line.lstrip("# ")), styles["Heading2"]))
        else:
            value = escape(line.removeprefix("> "))
            value = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", value)
            story.append(Paragraph(value, styles["BodyText"]))

    def footer(canvas, doc):
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(colors.HexColor("#667782"))
        canvas.drawString(21 * mm, 12 * mm, "Jebi Knowledge AI")
        canvas.drawRightString(A4[0] - 21 * mm, 12 * mm, str(doc.page))

    document.build(story, onFirstPage=footer, onLaterPages=footer)
    return output.getvalue()


def export_report(title: str, markdown: str, fmt: str, rows: Sequence[Mapping] | None = None) -> bytes:
    if fmt in {"md", "markdown"}:
        heading = " ".join(title.split())
        return f"# {heading}\n\n{markdown}\n".encode("utf-8")
    if fmt == "pdf":
        return _pdf(title, markdown)
    if fmt == "csv" and rows is not None:
        return _csv_bytes(rows)
    raise ValueError("Choose Markdown or PDF for text reports, or CSV for tabular data.")
