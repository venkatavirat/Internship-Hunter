from io import BytesIO
from fpdf import FPDF


def _safe(text: str) -> str:
    return (text or "").replace("\r", "").strip()


def build_resume_pdf(*, name: str, email: str, location: str, education: str, skills: str, summary: str, bullets: list[str], target_role: str = "") -> bytes:
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()
    pdf.set_font("Helvetica", "B", 16)
    pdf.cell(0, 10, _safe(name) or "Candidate", ln=True)
    pdf.set_font("Helvetica", "", 10)
    contact = " | ".join([p for p in [_safe(email), _safe(location), _safe(target_role)] if p])
    if contact:
        pdf.multi_cell(0, 6, contact)
    pdf.ln(2)

    def section(title: str):
        pdf.set_font("Helvetica", "B", 12)
        pdf.cell(0, 8, title, ln=True)
        pdf.set_font("Helvetica", "", 10)

    if _safe(summary):
        section("Professional Summary")
        pdf.multi_cell(0, 5, _safe(summary))
        pdf.ln(1)
    if _safe(skills):
        section("Skills")
        pdf.multi_cell(0, 5, _safe(skills))
        pdf.ln(1)
    if _safe(education):
        section("Education")
        pdf.multi_cell(0, 5, _safe(education))
        pdf.ln(1)
    if bullets:
        section("Relevant Experience / Highlights")
        for b in bullets[:12]:
            b = _safe(str(b))
            if not b:
                continue
            pdf.multi_cell(0, 5, f"- {b}")
        pdf.ln(1)

    pdf.set_font("Helvetica", "I", 8)
    pdf.multi_cell(0, 4, "Generated with truthful, candidate-provided information. Review before submitting.")
    out = BytesIO()
    pdf.output(out)
    return out.getvalue()
