# Redacts personal details from a statement PDF for use as a test fixture.
# Usage: python3 -I scripts/redact.py in.pdf out.pdf [bank name]   (needs: pip install pymupdf)
# Edit PHRASES for each new statement; always check the output with pdftotext.
import sys, re, pymupdf
src, dst = sys.argv[1], sys.argv[2]
# Fill in per statement, then delete again before committing. Never commit real names here.
PHRASES = [
    # "ACCOUNT HOLDER NAME", "BUSINESS NAME", "123 STREET LN", "ZIP-PLUS4", "1234 5678 9012",
    # payee names, Zelle memos, payee account numbers ...
]
# long reference ids that can identify the customer at a payee
WORD_RX = [re.compile(r"^ID:\d{7,}$"), re.compile(r"^INDN:\d{6,}$"), re.compile(r"^ID:[A-Za-z0-9]{12,}$")]
doc = pymupdf.open(src)
for page in doc:
    for p in PHRASES:
        for r in page.search_for(p):
            page.add_redact_annot(r, fill=(0, 0, 0))
    for w in page.get_text("words"):
        if any(rx.match(w[4]) for rx in WORD_RX):
            page.add_redact_annot(pymupdf.Rect(w[:4]), fill=(0, 0, 0))
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)
doc.set_metadata({"author": sys.argv[3] if len(sys.argv) > 3 else "", "producer": "redacted fixture", "title": "", "subject": "", "keywords": "", "creator": ""})
doc.save(dst, garbage=4, deflate=True, clean=True)
