# Reader accuracy

Written by `packages/parser/test/accuracy.test.ts` on every test run. The build fails if a bank's reader gets fewer than 99% of rows exactly right (date, amount and description) or can't prove the statement complete. The answers were checked row by row against the PDFs.

| Bank | Statement | Rows | Bank reader: rows exactly right | Proven complete | General reader: dates and amounts right | General reader proven |
| --- | --- | --- | --- | --- | --- | --- |
| Bank of America | `bofa-business-checking-2026-01.pdf` | 75 | 100.0% | Yes | 100.0% | Yes |
| Bank of America | `bofa-business-checking-2026-02.pdf` | 57 | 100.0% | Yes | 100.0% | Yes |
| Chase | `chase-credit-card-2026-11.pdf` | 2 | 100.0% | Yes | 100.0% | Yes |

The AI reader is only used for layouts neither reader knows, and always goes to review; it has no score here until it runs with a real key.
