"""Controlled tabular operations over uploaded CSV and XLSX files."""

from __future__ import annotations

import csv
import io
import math
import re
from datetime import date, datetime
from numbers import Number
from typing import TYPE_CHECKING

from app.services.ingestion import MAX_TABLE_COLUMNS, MAX_TABLE_ROWS, DocumentError, validate_upload

if TYPE_CHECKING:
    import pandas as pd


def _headers(row: tuple | list) -> list[str]:
    names = []
    occupied = set()
    for index, cell in enumerate(row, start=1):
        name = str(cell).strip()[:120] if cell is not None else ""
        base = name or f"Column {index}"
        name = base
        counter = 2
        while name in occupied:
            name = f"{base} ({counter})"
            counter += 1
        occupied.add(name)
        names.append(name)
    return names


def _read_rows(rows) -> pd.DataFrame:
    import pandas as pd

    columns = None
    records = []
    for index, row in enumerate(rows, start=1):
        if index > MAX_TABLE_ROWS + 1 or len(row) > MAX_TABLE_COLUMNS:
            raise DocumentError("The dataset exceeds the supported row or column limit.")
        if not any(value is not None and value != "" for value in row):
            continue
        if columns is None:
            columns = _headers(row)
            continue
        if len(row) > len(columns):
            raise DocumentError("One or more rows contain more values than the dataset header.")
        values = [value.strip() if isinstance(value, str) else value for value in row]
        cells = [value if value != "" else None for value in values]
        records.append(cells + [None] * (len(columns) - len(cells)))
    if columns is None or not records:
        raise DocumentError("The dataset needs a header and at least one populated row.")
    frame = pd.DataFrame(records, columns=columns)
    for name in columns:
        present = frame[name].dropna()
        if present.empty or present.map(lambda value: isinstance(value, (bool, date, datetime))).any():
            continue
        if present.map(lambda value: isinstance(value, str) and bool(re.fullmatch(r"[+-]?0\d+", value))).any():
            continue
        try:
            numeric = pd.to_numeric(frame[name], errors="raise")
        except (ValueError, TypeError):
            continue
        frame[name] = numeric.replace([float("inf"), -float("inf")], float("nan"))
    return frame


def _read_dataset(filename: str, data: bytes, sheet: str | None) -> tuple[pd.DataFrame, str]:
    extension = validate_upload(filename, data, len(data))
    if extension == "csv":
        try:
            rows = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
            return _read_rows(rows), "CSV"
        except csv.Error as exc:
            raise DocumentError("The dataset is not a valid comma-separated CSV.") from exc
    if extension != "xlsx":
        raise DocumentError("Upload a CSV or XLSX file to run dataset analysis.")
    from openpyxl import load_workbook

    workbook = None
    try:
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
        worksheet = workbook[sheet] if sheet else workbook.worksheets[0]
        if (worksheet.max_row or 0) > MAX_TABLE_ROWS + 1 or (worksheet.max_column or 0) > MAX_TABLE_COLUMNS:
            raise DocumentError("The dataset exceeds the supported row or column limit.")
        worksheet.reset_dimensions()
        return _read_rows(worksheet.values), worksheet.title
    except DocumentError:
        raise
    except (KeyError, IndexError, OSError, ValueError, SyntaxError) as exc:
        raise DocumentError("The workbook or selected worksheet could not be opened.") from exc
    finally:
        if workbook is not None:
            workbook.close()


def _json_value(value):
    import pandas as pd

    if pd.isna(value):
        return None
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, bool):
        return value
    if isinstance(value, Number):
        scalar = value.item() if hasattr(value, "item") else value
        if isinstance(scalar, int):
            return scalar
        return round(float(scalar), 6) if math.isfinite(scalar) else None
    return str(value)[:500]


def analyze_dataset(
    filename: str,
    data: bytes,
    group_by: str | None = None,
    value_column: str | None = None,
    date_column: str | None = None,
    *,
    sheet: str | None = None,
    question: str | None = None,
) -> dict:
    import pandas as pd

    frame, selected_sheet = _read_dataset(filename, data, sheet)
    numeric = list(frame.select_dtypes(include="number").columns)
    if group_by is not None and group_by not in frame.columns:
        raise DocumentError("Select an existing column to group by.")
    if date_column is not None and date_column not in frame.columns:
        raise DocumentError("Select an existing date column.")
    if value_column is not None and value_column not in numeric:
        raise DocumentError("Select a numeric column for aggregation.")
    if question:
        columns_by_length = sorted(frame.columns, key=len, reverse=True)
        group_by = group_by or next((
            name for name in columns_by_length
            if re.search(rf"\b(?:by|per|grouped by)\s+{re.escape(name)}\b", question, re.I)
        ), None)
        value_column = value_column or next((
            name for name in columns_by_length
            if name in numeric and name != group_by and re.search(rf"\b{re.escape(name)}\b", question, re.I)
        ), None)
    value_column = value_column or next(iter(numeric), None)

    summary = []
    for name in frame.columns:
        column = frame[name]
        stats = {"name": name, "type": str(column.dtype), "missing": int(column.isna().sum()), "distinct": int(column.nunique())}
        if name in numeric:
            stats.update({
                "count": int(column.count()), "mean": _json_value(column.mean()), "median": _json_value(column.median()),
                "sum": _json_value(column.sum(min_count=1)), "min": _json_value(column.min()), "max": _json_value(column.max()),
                "std": _json_value(column.std()),
            })
        summary.append(stats)

    grouped = []
    if group_by:
        grouped_frame = frame.groupby(group_by, dropna=False, sort=False)
        grouped = [{"group": _json_value(group), "count": int(count)} for group, count in grouped_frame.size().nlargest(30).items()]
        if value_column:
            grouped = [
                {"group": _json_value(group), "count": int(count), "sum": _json_value(total), "mean": _json_value(mean)}
                for group, count, total, mean in grouped_frame[value_column].agg(
                    count="size", sum=lambda values: values.sum(min_count=1), mean="mean",
                ).nlargest(30, "count").itertuples()
            ]

    date_column = date_column or next(
        (name for name in frame.columns if name not in numeric and re.search(r"\b(date|month|timestamp|time)\b", name.replace("_", " "), re.I)),
        None,
    )
    trend = []
    if date_column:
        dates = pd.to_datetime(frame[date_column], errors="coerce", format="mixed", utc=True)
        months = dates.dt.strftime("%Y-%m").rename("period")
        counts = frame.groupby(months, sort=True).size().tail(24)
        totals = frame[value_column].groupby(months, sort=True).sum(min_count=1) if value_column else None
        trend = [{"period": period, "count": int(count), "value": _json_value(totals[period]) if totals is not None else int(count)} for period, count in counts.items()]

    correlations = []
    if len(numeric) >= 2:
        matrix = frame[numeric[:12]].corr(min_periods=3)
        for index, first in enumerate(matrix.columns):
            for second in matrix.columns[index + 1:]:
                score = _json_value(matrix.loc[first, second])
                if score is not None:
                    correlations.append({"first": first, "second": second, "coefficient": score})

    return {
        "sheet": selected_sheet, "rows": len(frame), "column_count": len(frame.columns), "columns": summary,
        "missing_values": int(frame.isna().sum().sum()),
        "preview": [{name: _json_value(value) for name, value in record.items()} for record in frame.head(15).to_dict("records")],
        "group_by": group_by, "value_column": value_column, "date_column": date_column,
        "grouped": grouped, "trend": trend, "correlations": correlations,
    }
