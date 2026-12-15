# Statement fixtures

Real statements, redacted with `scripts/redact.py` (true redaction: the text is removed from the PDF, not just covered).
Removed: account holder and business names, mailing address, full account number, individual payee names, Zelle memos,
customer reference IDs. Kept: dates, amounts, balances, merchant names and layout, so the parser is tested on real layouts.

| File | Bank | Type | Period | Credits | Debits incl. fees | Printed totals |
| --- | --- | --- | --- | --- | --- | --- |
| `bofa/bofa-business-checking-2026-01.pdf` | Bank of America | Business checking | Jan 1 to 31, 2026 | 9 rows | 66 rows (63 + 3 fees) | open 2,400.64 · credits 13,469.59 · debits 11,362.16 · fees 22.50 · close 4,485.57 |
| `bofa/bofa-business-checking-2026-02.pdf` | Bank of America | Business checking | Feb 1 to 28, 2026 | 7 rows | 50 rows (47 + 3 fees) | open 4,485.57 · credits 12,335.14 · debits 11,905.11 · fees 30.00 · close 4,885.60 |

Expected parse output for each file (`*.expected.json`) is added in Phase 3 and checked by hand against the PDF.

## Chase

| File | Period | Previous balance | Payments, credits | Purchases | Fees | Interest | New balance | Rows |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `chase/chase-credit-card-2026-11.pdf` | 10/20/26 to 11/19/26 | $14,180.78 | −$500.00 | $0.00 | $0.00 | +$335.27 | $14,016.05 | 2 |

Credit card amounts are stored from the cardholder's side: purchases and interest negative, payments positive, balances negative.

`bofa/bofa-business-checking-2026-02-scanned.pdf` is the February statement turned into page images, to test OCR.
