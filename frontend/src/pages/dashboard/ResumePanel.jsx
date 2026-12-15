import { FileText, UploadSimple } from '@phosphor-icons/react'
import { EmptyState, ErrorMsg, InfoMsg, PanelHeader, SuccessMsg, SkeletonList } from '../../components/Ui.jsx'

export default function ResumePanel({ state }) {
  const {
    resumeTargetRole,
    setResumeTargetRole,
    resumeJd,
    setResumeJd,
    resumeText,
    setResumeText,
    resumeResult,
    resumeLoading,
    resumeErr,
    resumeMsg,
    onResumeAssist,
    onResumeUpload,
    onDownloadTailoredPdf,
  } = state

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Resume assist"
        title="Resume assistance"
        description="Get truthful, job specific suggestions for tailoring your resume. The tool will not invent experience or credentials."
      />
      <ErrorMsg error={resumeErr} />
      <SuccessMsg message={resumeMsg} />

      <div className="split">
        <form onSubmit={onResumeAssist}>
          <div className="field">
            <label htmlFor="resume-role">Target role (optional)</label>
            <input
              id="resume-role"
              type="text"
              value={resumeTargetRole}
              onChange={(event) => setResumeTargetRole(event.target.value)}
              placeholder="e.g. Backend Engineering Intern"
            />
          </div>
          <div className="field">
            <label htmlFor="resume-jd">Job description *</label>
            <textarea
              id="resume-jd"
              value={resumeJd}
              onChange={(event) => setResumeJd(event.target.value)}
              placeholder="Paste the job description..."
              required
              minLength={20}
            />
          </div>
          <div className="field">
            <label htmlFor="resume-text">Your resume text *</label>
            <textarea
              id="resume-text"
              className="textarea-tall"
              value={resumeText}
              onChange={(event) => setResumeText(event.target.value)}
              placeholder="Paste your resume text..."
              required
              minLength={20}
            />
            <p className="hint caption-3">You can also extract text from a PDF or TXT file.</p>
          </div>
          <div className="form-actions">
            <label className="btn btn-secondary upload-button">
              <UploadSimple size={18} aria-hidden="true" /> Upload PDF/TXT
              <input
                type="file"
                accept=".pdf,.txt,text/plain,application/pdf"
                onChange={onResumeUpload}
                className="sr-only"
              />
            </label>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={resumeLoading || resumeJd.trim().length < 20 || resumeText.trim().length < 20}
            >
              {resumeLoading ? 'Generating...' : 'Get suggestions'}
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={onDownloadTailoredPdf}
              disabled={resumeLoading || resumeJd.trim().length < 20 || resumeText.trim().length < 20}
            >
              Download tailored PDF
            </button>
          </div>
        </form>

        <div className="result-column">
          {resumeLoading && (
            <div className="result-loading">
              <p className="title-3">Generating suggestions...</p>
              <SkeletonList count={2} />
            </div>
          )}
          {!resumeResult && !resumeLoading && (
            <EmptyState icon={FileText} title="Tailoring suggestions will appear here">
              Add a job description and resume text, then request suggestions.
            </EmptyState>
          )}
          {resumeResult && !resumeLoading && (
            <div className="resume-result">
              <p className="caption-3 muted result-model">Model: {resumeResult.model_used || 'unknown'}</p>
              <InfoMsg>{resumeResult.caution}</InfoMsg>

              <div className="result-block">
                <p className="section-title">Tailored summary</p>
                <div className="pre body-6">{resumeResult.tailored_summary || '-'}</div>
              </div>

              <div className="result-block">
                <p className="section-title">Suggested bullets</p>
                <ul className="list body-6">
                  {(resumeResult.suggested_bullets || []).map((bullet, index) => (
                    <li key={`${bullet}-${index}`}>{bullet}</li>
                  ))}
                </ul>
              </div>

              <div className="result-block">
                <p className="section-title">Keywords to add (only if true)</p>
                <div className="tags">
                  {(resumeResult.keywords_to_add || []).map((keyword, index) => (
                    <span className="tag caption-3" key={`${keyword}-${index}`}>{keyword}</span>
                  ))}
                </div>
              </div>

              <div className="result-block">
                <p className="section-title">Formatting tips</p>
                <ul className="list body-6">
                  {(resumeResult.formatting_tips || []).map((tip, index) => (
                    <li key={`${tip}-${index}`}>{tip}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
