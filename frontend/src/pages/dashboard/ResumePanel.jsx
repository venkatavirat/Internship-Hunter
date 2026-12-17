import { useEffect } from 'react'
import { ArrowCounterClockwise, DownloadSimple, Eye, FileDoc, FileText, FloppyDisk, GitDiff, Target, UploadSimple } from '@phosphor-icons/react'
import { AuthRequiredGate, EmptyState, ErrorMsg, InfoMsg, PanelHeader, SuccessMsg, SkeletonList } from '../../components/Ui.jsx'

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
    resumeUploadLoading,
    resumeDownloading,
    resumeDownloadFormat,
    resumeErr,
    resumeMsg,
    onResumeAssist,
    onResumeUpload,
    onDownloadTailoredPdf,
    onDownloadTailoredDocx,
    resumeStructured,
    setResumeStructured,
    resumeFilename,
    applyExtractedToProfile,
    resumeVersions,
    resumeVersionsLoading,
    resumeVersionsErr,
    resumeVersionSaving,
    loadResumeVersions,
    saveResumeVersion,
    restoreResumeVersion,
    resumePreview,
    resumePreviewLoading,
    onPreviewResume,
    runFitFromResume,
    resumeCompareLeft,
    setResumeCompareLeft,
    resumeCompareRight,
    setResumeCompareRight,
    resumeCompare,
    resumeCompareLoading,
    compareSelectedVersions,
    currentUser,
    authChecking,
    demoAvailable,
    authLoading,
    openAuthModal,
    onDemoLogin,
    setTab,
  } = state

  useEffect(() => {
    if (currentUser) loadResumeVersions?.()
  }, [currentUser, loadResumeVersions])

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Resume"
          title="Resume & profile extraction"
          description="Upload a resume, save versions, tailor for a job, and export PDF/DOCX."
        />
        <AuthRequiredGate
          title="Sign in to access your resume workspace"
          description="Uploaded resumes, saved versions, and tailored exports belong privately to your account."
          onSignIn={() => openAuthModal('Sign in to upload, tailor, and export your resume.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  function updateStructuredField(field, value) {
    setResumeStructured((prev) => ({ ...(prev || {}), [field]: value }))
  }

  function updateStructuredLines(field, textValue, separator = '\n') {
    const items = textValue
      .split(separator === ',' ? /[,\n]+/ : /\n+/)
      .map((item) => item.trim())
      .filter(Boolean)
    setResumeStructured((prev) => ({ ...(prev || {}), [field]: items }))
  }

  const isDeterministicAssist = Boolean(resumeResult && (resumeResult.ai_used === false || resumeResult.analysis_mode === 'deterministic'))

  return (
    <section className="dashboard-panel" aria-busy={resumeLoading || resumeUploadLoading || resumeDownloading}>
      <PanelHeader
        eyebrow="Resume"
        title="Resume & profile extraction"
        description="Upload a PDF/DOCX/TXT resume, review and edit extracted fields, preserve version history, tailor for a job, and preview or export PDF/DOCX."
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
              placeholder="Backend Intern"
            />
          </div>
          <div className="field">
            <label htmlFor="resume-jd">Job description</label>
            <textarea
              id="resume-jd"
              value={resumeJd}
              onChange={(event) => setResumeJd(event.target.value)}
              placeholder="Paste the job description here..."
            />
          </div>
          <div className="field">
            <label htmlFor="resume-file">Upload resume (PDF, DOCX, or TXT)</label>
            <input
              id="resume-file"
              type="file"
              accept=".pdf,.docx,.txt,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              disabled={resumeUploadLoading}
              onChange={onResumeUpload}
            />
            <p className="note" role="status">
              {resumeUploadLoading
                ? 'Extracting resume…'
                : resumeFilename
                  ? `Selected file: ${resumeFilename}. Original upload is preserved in Version History.`
                  : 'Extraction is deterministic (no OCR for scanned image PDFs). Review extracted fields before saving.'}
            </p>
          </div>
          <div className="field">
            <label htmlFor="resume-text">Your resume text</label>
            <textarea
              id="resume-text"
              value={resumeText}
              onChange={(event) => setResumeText(event.target.value)}
              placeholder="Paste or edit your resume text here..."
            />
          </div>
          <div className="btn-row">
            <button className="btn btn-primary" type="submit" disabled={resumeLoading || resumeDownloading}>
              <FileText size={18} aria-hidden="true" />
              {resumeLoading ? 'Generating...' : 'Get tailoring suggestions'}
            </button>
            <button className="btn btn-secondary" type="button" onClick={onPreviewResume} disabled={resumePreviewLoading || resumeDownloading}>
              <Eye size={18} aria-hidden="true" />
              {resumePreviewLoading ? 'Loading preview...' : 'Preview profile export'}
            </button>
            <button className="btn btn-secondary" type="button" onClick={onDownloadTailoredPdf} disabled={resumeLoading || resumeDownloading}>
              <DownloadSimple size={18} aria-hidden="true" />
              {resumeDownloadFormat === 'pdf' ? 'Preparing PDF...' : 'Download profile PDF'}
            </button>
            <button className="btn btn-secondary" type="button" onClick={onDownloadTailoredDocx} disabled={resumeLoading || resumeDownloading}>
              <FileDoc size={18} aria-hidden="true" />
              {resumeDownloadFormat === 'docx' ? 'Preparing DOCX...' : 'Download profile DOCX'}
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => saveResumeVersion(resumeResult ? 'tailored' : 'edited')} disabled={resumeVersionSaving || !resumeText.trim()}>
              <FloppyDisk size={18} aria-hidden="true" />
              {resumeVersionSaving ? 'Saving version...' : 'Save version'}
            </button>
            {resumeJd.trim().length >= 20 && (
              <button className="btn btn-quiet" type="button" onClick={runFitFromResume}>
                <Target size={18} aria-hidden="true" />
                Run Job Fit
              </button>
            )}
          </div>
          <p className="note">Profile exports use saved profile data only (reordered for the target job when provided). AI suggestions are never inserted automatically.</p>
        </form>

        <div className="resume-results" aria-live="polite">
          {resumeStructured && (
            <div className="result-card" style={{ marginBottom: 12 }}>
              <h3>Extracted fields (review &amp; edit)</h3>
              <p className="muted small">
                Extracted deterministically from your uploaded file. Edit any inaccuracies below, then apply to empty fields in your Career Profile.
              </p>
              <div className="grid-2 extracted-edit-grid">
                <div className="field">
                  <label htmlFor="ext-name">Name</label>
                  <input id="ext-name" type="text" value={resumeStructured.name || ''} onChange={(e) => updateStructuredField('name', e.target.value)} placeholder="—" />
                </div>
                <div className="field">
                  <label htmlFor="ext-email">Email</label>
                  <input id="ext-email" type="email" value={resumeStructured.email || ''} onChange={(e) => updateStructuredField('email', e.target.value)} placeholder="—" />
                </div>
                <div className="field">
                  <label htmlFor="ext-phone">Phone</label>
                  <input id="ext-phone" type="text" value={resumeStructured.phone || ''} onChange={(e) => updateStructuredField('phone', e.target.value)} placeholder="—" />
                </div>
                <div className="field">
                  <label htmlFor="ext-location">Location</label>
                  <input id="ext-location" type="text" value={resumeStructured.location || ''} onChange={(e) => updateStructuredField('location', e.target.value)} placeholder="—" />
                </div>
              </div>
              <div className="field">
                <label htmlFor="ext-skills">Skills (comma separated)</label>
                <input
                  id="ext-skills"
                  type="text"
                  value={(resumeStructured.skills || []).join(', ')}
                  onChange={(e) => updateStructuredLines('skills', e.target.value, ',')}
                  placeholder="Python, SQL, React"
                />
              </div>
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="ext-education">Education</label>
                  <textarea
                    id="ext-education"
                    className="textarea-short"
                    value={(resumeStructured.education || []).join('\n')}
                    onChange={(e) => updateStructuredLines('education', e.target.value)}
                    placeholder="—"
                  />
                </div>
                <div className="field">
                  <label htmlFor="ext-projects">Projects</label>
                  <textarea
                    id="ext-projects"
                    className="textarea-short"
                    value={(resumeStructured.projects || []).join('\n')}
                    onChange={(e) => updateStructuredLines('projects', e.target.value)}
                    placeholder="—"
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="ext-experience">Experience</label>
                <textarea
                  id="ext-experience"
                  className="textarea-short"
                  value={(resumeStructured.experience || []).join('\n')}
                  onChange={(e) => updateStructuredLines('experience', e.target.value)}
                  placeholder="—"
                />
              </div>
              {(resumeStructured.warnings || []).length > 0 && <InfoMsg>{resumeStructured.warnings.join(' ')}</InfoMsg>}
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn btn-secondary btn-sm" type="button" onClick={applyExtractedToProfile}>
                  <UploadSimple size={16} aria-hidden="true" />
                  Apply to profile (empty fields)
                </button>
              </div>
            </div>
          )}

          {resumePreview && (
            <div className="result-card resume-preview-card" style={{ marginBottom: 12 }}>
              <div className="analyze-provenance-row">
                <h3 style={{ margin: 0 }}>Profile export preview</h3>
                <span className="pill ok">Saved profile only</span>
              </div>
              <p className="body-6" style={{ marginTop: 8 }}>
                <strong>{resumePreview.name}</strong>
                {[resumePreview.email, resumePreview.phone, resumePreview.location].filter(Boolean).length > 0
                  ? ` · ${[resumePreview.email, resumePreview.phone, resumePreview.location].filter(Boolean).join(' | ')}`
                  : ''}
              </p>
              {resumePreview.target_role && <p className="caption-3 muted">Target role: {resumePreview.target_role}</p>}
              <div className="divider" />
              {(resumePreview.sections || []).map((section) => (
                <div key={section.title} style={{ marginBottom: 10 }}>
                  <p className="section-title">{section.title}</p>
                  <p className="body-6" style={{ whiteSpace: 'pre-line' }}>{section.content}</p>
                </div>
              ))}
              <p className="caption-3 muted">{resumePreview.note}</p>
            </div>
          )}

          {resumeLoading && <SkeletonList count={4} />}

          {!resumeLoading && !resumeResult && !resumeStructured && !resumePreview && (
            <EmptyState
              title="No suggestions yet"
              text="Paste a job description and your resume text to generate tailoring suggestions, or upload a PDF/DOCX/TXT file to extract and review fields."
            />
          )}

          {resumeResult && (
            <div className="result-card">
              <div className="analyze-provenance-row" style={{ marginBottom: 8 }}>
                <h3 style={{ margin: 0 }}>Tailored summary</h3>
                <span className={`pill ${isDeterministicAssist ? 'warn' : 'ok'}`}>
                  {isDeterministicAssist ? 'Rule-based fallback' : 'AI-assisted'}
                </span>
              </div>
              {resumeResult.warning && <InfoMsg>{resumeResult.warning}</InfoMsg>}
              <p>{resumeResult.tailored_summary || 'No summary returned.'}</p>
              <div className="divider" />
              <div className="grid-2">
                <div>
                  <h3>Suggested bullets</h3>
                  <ul className="list">
                    {(resumeResult.suggested_bullets || []).length ? (
                      resumeResult.suggested_bullets.map((item, index) => <li key={index}>{item}</li>)
                    ) : <li>No bullets returned.</li>}
                  </ul>
                </div>
                <div>
                  <h3>Keywords to add</h3>
                  <div className="chips">
                    {(resumeResult.keywords_to_add || []).length ? (
                      resumeResult.keywords_to_add.map((item) => <span key={item} className="chip chip-accent">{item}</span>)
                    ) : <span className="chip">No keyword gaps detected</span>}
                  </div>
                </div>
              </div>
              <div className="divider" />
              <h3>Formatting tips</h3>
              <ul className="list">
                {(resumeResult.formatting_tips || []).length ? (
                  resumeResult.formatting_tips.map((item, index) => <li key={index}>{item}</li>)
                ) : <li>No formatting tips returned.</li>}
              </ul>
              <p className="note">
                {isDeterministicAssist
                  ? `Method: ${resumeResult.model_used || 'deterministic_v3'} (no AI fabrication).`
                  : `Provider: ${resumeResult.provider_used || 'free AI'} · Model: ${resumeResult.model_used}.`}
                {' '}Review every suggestion for accuracy before using it.
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="divider" />
      <h3>Resume versions</h3>
      <p className="muted small">Original uploads and saved snapshots are preserved in your account. Restore any version to edit without losing history, or compare two versions.</p>
      <ErrorMsg error={resumeVersionsErr} />
      <div className="grid-3" style={{ marginTop: 10 }}>
        <div className="field">
          <label htmlFor="cmp-left">Left version</label>
          <select id="cmp-left" value={resumeCompareLeft} onChange={(e) => setResumeCompareLeft(e.target.value)}>
            <option value="">Select version</option>
            {(resumeVersions || []).map((v) => <option key={v.id} value={v.id}>#{v.id} {v.kind} - {v.label || v.target_role || 'resume'}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cmp-right">Right version</label>
          <select id="cmp-right" value={resumeCompareRight} onChange={(e) => setResumeCompareRight(e.target.value)}>
            <option value="">Select version</option>
            {(resumeVersions || []).map((v) => <option key={v.id} value={v.id}>#{v.id} {v.kind} - {v.label || v.target_role || 'resume'}</option>)}
          </select>
        </div>
        <div className="field" style={{ alignSelf: 'end' }}>
          <button className="btn btn-secondary" type="button" onClick={compareSelectedVersions} disabled={resumeCompareLoading}><GitDiff size={18} aria-hidden="true" />{resumeCompareLoading ? 'Comparing...' : 'Compare'}</button>
        </div>
      </div>

      {resumeCompare && (
        <div className="result-card" style={{ marginTop: 12 }}>
          <h3>Comparison</h3>
          <p className="small muted">{resumeCompare.left_label} — {resumeCompare.right_label} {resumeCompare.summary_changed ? '(summary changed)' : '(summary unchanged)'}</p>
          {((resumeCompare.skills_added || []).length > 0 || (resumeCompare.skills_removed || []).length > 0) && (
            <div className="grid-2" style={{ marginBottom: 10 }}>
              <div>
                <div className="k">Skills added</div>
                <p className="small">{(resumeCompare.skills_added || []).join(', ') || 'None'}</p>
              </div>
              <div>
                <div className="k">Skills removed</div>
                <p className="small">{(resumeCompare.skills_removed || []).join(', ') || 'None'}</p>
              </div>
            </div>
          )}
          <div className="grid-2">
            <div>
              <div className="k">Added lines</div>
              <ul className="list compact">{(resumeCompare.added_lines || []).length ? resumeCompare.added_lines.slice(0, 20).map((x, i) => <li key={i}>{x}</li>) : <li>None</li>}</ul>
            </div>
            <div>
              <div className="k">Removed lines</div>
              <ul className="list compact">{(resumeCompare.removed_lines || []).length ? resumeCompare.removed_lines.slice(0, 20).map((x, i) => <li key={i}>{x}</li>) : <li>None</li>}</ul>
            </div>
          </div>
          {((resumeCompare.added_bullets || []).length > 0 || (resumeCompare.removed_bullets || []).length > 0) && (
            <div className="grid-2" style={{ marginTop: 10 }}>
              <div>
                <div className="k">Added suggested bullets</div>
                <ul className="list compact">{(resumeCompare.added_bullets || []).slice(0, 10).map((x, i) => <li key={i}>{x}</li>)}</ul>
              </div>
              <div>
                <div className="k">Removed suggested bullets</div>
                <ul className="list compact">{(resumeCompare.removed_bullets || []).slice(0, 10).map((x, i) => <li key={i}>{x}</li>)}</ul>
              </div>
            </div>
          )}
        </div>
      )}

      {resumeVersionsLoading && <SkeletonList count={2} />}
      {!resumeVersionsLoading && !resumeVersionsErr && resumeVersions.length === 0 && (
        <EmptyState title="No resume versions saved" text="Upload or edit resume text, then save a version to keep a comparison history." />
      )}
      {!resumeVersionsLoading && !resumeVersionsErr && resumeVersions.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="table">
            <thead><tr><th>ID</th><th>Kind</th><th>Label</th><th>Source file</th><th>Target role</th><th>Created</th><th>Actions</th></tr></thead>
            <tbody>
              {resumeVersions.map((v) => (
                <tr key={v.id}>
                  <td>#{v.id}</td>
                  <td>{v.kind}</td>
                  <td>{v.label || '—'}</td>
                  <td>{v.source_filename || '—'}</td>
                  <td>{v.target_role || '—'}</td>
                  <td>{v.created_at ? new Date(v.created_at).toLocaleString() : '—'}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-quiet btn-sm"
                      onClick={() => restoreResumeVersion(v)}
                    >
                      <ArrowCounterClockwise size={15} aria-hidden="true" /> Restore
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
