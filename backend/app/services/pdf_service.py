from io import BytesIO

from fpdf import FPDF


def _safe(text: str) -> str:
    if not text:
        return ""
    # Core PDF fonts are latin-1 only. Replace typography that Gemini commonly emits.
    replacements = {
        "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
        "\u2013": "-", "\u2014": "-", "\u2026": "...", "\u00a0": " ",
    }
    for old, new in replacements.items():
        text = text.replace(old, new)
    text = text.encode("latin-1", errors="ignore").decode("latin-1")
    return text.replace("\r", "").strip()


def _wrap_words(text: str, max_chars: int = 110) -> list[str]:
    words = text.split()
    lines: list[str] = []
    current = ""
    for word in words:
        if len(word) > max_chars:
            word = word[:max_chars]
        candidate = f"{current} {word}".strip()
        if current and len(candidate) > max_chars:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines or ["-"]


def _write_lines(pdf: FPDF, text: str, height: float = 5) -> None:
    for line in _wrap_words(_safe(text)):
        pdf.cell(0, height, line, ln=True)


def build_resume_pdf(*, name: str, email: str, location: str, education: str, skills: str, summary: str, bullets: list[str], target_role: str = "") -> bytes:
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()
    pdf.set_font("Helvetica", "B", 16)
    pdf.cell(0, 10, _safe(name) or "Candidate", ln=True)
    pdf.set_font("Helvetica", "", 10)
    contact = " | ".join([p for p in [_safe(email), _safe(location), _safe(target_role)] if p])
    if contact:
        _write_lines(pdf, contact, 6)
    pdf.ln(2)

    def section(title: str) -> None:
        pdf.set_font("Helvetica", "B", 12)
        pdf.cell(0, 8, title, ln=True)
        pdf.set_font("Helvetica", "", 10)

    if _safe(summary):
        section("Professional Summary")
        _write_lines(pdf, summary)
        pdf.ln(1)
    if _safe(skills):
        section("Skills")
        _write_lines(pdf, skills)
        pdf.ln(1)
    if _safe(education):
        section("Education")
        _write_lines(pdf, education)
        pdf.ln(1)
    if bullets:
        section("Relevant Experience / Highlights")
        for b in bullets[:12]:
            b = _safe(str(b))
            if not b:
                continue
            _write_lines(pdf, f"- {b}")
        pdf.ln(1)

    pdf.set_font("Helvetica", "I", 8)
    pdf.cell(0, 4, "Generated with truthful, candidate-provided information. Review before submitting.", ln=True)
    out = BytesIO()
    pdf.output(out)
    return out.getvalue()
