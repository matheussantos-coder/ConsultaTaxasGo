from __future__ import annotations

import json
import sys
from pathlib import Path

from openpyxl import load_workbook


def normalize_cell(value):
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:
            pass
    return value


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"error": "USAGE", "message": "python read_excel_sheet.py <file> <sheet>"}))
        return 2

    file_path = Path(sys.argv[1])
    sheet_name = sys.argv[2]

    workbook = load_workbook(file_path, read_only=True, data_only=True)
    if sheet_name not in workbook.sheetnames:
        print(json.dumps({"error": "SHEET_NOT_FOUND", "sheet": sheet_name, "availableSheets": workbook.sheetnames}))
        return 3

    worksheet = workbook[sheet_name]
    rows = worksheet.iter_rows(values_only=True)
    headers = [str(value or "").strip() for value in next(rows)]

    payload = []
    for row_index, row in enumerate(rows, start=2):
        record = {}
        for index, header in enumerate(headers):
            record[header] = normalize_cell(row[index] if index < len(row) else None)
        payload.append({"rowNumber": row_index, "values": record})

    print(json.dumps({
        "sheet": sheet_name,
        "headers": headers,
        "rows": payload
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
