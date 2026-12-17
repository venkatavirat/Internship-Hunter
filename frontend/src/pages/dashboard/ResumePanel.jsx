import { useEffect } from 'react'
import { DownloadSimple, FileDoc, FileText, FloppyDisk, GitDiff, UploadSimple } from '@phosphor-icons/react'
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
    resumeFilename,
    applyExtractedToProfile,
    resumeVersions,
    resumeVersionsLoading,
    resumeVersionsErr,
    resumeVersionSaving,
    loadResumeVersions,
    saveResumeVersion,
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

  return (
    <section className="dashboard-panel" aria-busy={resumeLoading || resumeUploadLoading || resumeDownloading}>
      <PanelHeader
        eyebrow="Resume"
        title="Resume & profile extraction"
        description="Upload a PDF/DOCX/TXT resume, review extracted fields, save versions, tailor for a job, and download PDF/DOCX. The app never invents credentials."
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
                  ? `Selected file: ${resumeFilename}. Review extracted text and fields before saving.`
                  : 'Extraction is deterministic. Review before saving; scanned/image PDFs may need manual paste.'}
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
            <button className="btn" type="submit" disabled={resumeLoading || resumeDownloading}>
              <FileText size={18} aria-hidden="true" />
              {resumeLoading ? 'Generating...' : 'Get suggestions'}
            </button>
            <button className="btn btn-secondary" type="button" onClick={onDownloadTailoredPdf} disabled={resumeLoading || resumeDownloading}>
              <DownloadSimple size={18} aria-hidden="true" />
              {resumeDownloadFormat === 'pdf' ? 'Preparing PDF...' : 'Download profile PDF'}
            </button>
            <button className="btn btn-secondary" type="button" onClick={onDownloadTailoredDocx} disabled={resumeLoading || resumeDownloading}>
              <FileDoc size={18} aria-hidden="true" />
              {resumeDownloadFormat === 'docx' ? 'Preparing DOCX...' : 'Download profile DOCX'}
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => saveResumeVersion(resumeResult ? 'tailored' : 'uploaded')} disabled={resumeVersionSaving || !resumeText.trim()}>
              <FloppyDisk size={18} aria-hidden="true" />
              {resumeVersionSaving ? 'Saving version...' : 'Save version'}
            </button>
          </div>
          <p className="note">Profile downloads use saved profile information only. The job description can reorder sections, but AI output is never inserted into the files.</p>
        </form>

        <div className="resume-results" aria-live="polite">
          {resumeStructured ? (
            <div className="result-card" style={{ marginBottom: 12 }}>
              <h3>Extracted fields (review)</h3>
              <p className="muted small">Only evidence found in the uploaded file is shown. Apply to profile fills empty fields only.</p>
              <div className="mini-grid">
                <div className="mini-stat"><div className="k">Name</div><div className="v" style={{fontSize:14}}>{resumeStructured.name || '?'}</div></div>
                <div className="mini-stat"><div className="k">Email</div><div className="v" style={{fontSize:14}}>{resumeStructured.email || '?'}</div></div>
                <div className="mini-stat"><div className="k">Phone</div><div className="v" style={{fontSize:14}}>{resumeStructured.phone || '?'}</div></div>
              </div>
              <div className="divider" />
              <div className="k">Skills</div><p className="small">{(resumeStructured.skills || []).join(', ') || '?'}</p>
              <div className="k">Education</div><ul className="list compact">{(resumeStructured.education || []).length ? resumeStructured.education.map((x,i)=><li key={i}>{x}</li>) : <li>?</li>}</ul>
              <div className="k">Projects</div><ul className="list compact">{(resumeStructured.projects || []).length ? resumeStructured.projects.map((x,i)=><li key={i}>{x}</li>) : <li>?</li>}</ul>
              <div className="k">Experience</div><ul className="list compact">{(resumeStructured.experience || []).length ? resumeStructured.experience.map((x,i)=><li key={i}>{x}</li>) : <li>?</li>}</ul>
              {(resumeStructured.warnings || []).length > 0 && <InfoMsg message={resumeStructured.warnings.join(' ')} />}
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn btn-secondary btn-sm" type="button" onClick={applyExtractedToProfile}><UploadSimple size={16} aria-hidden="true" />Apply to profile (empty fields)</button>
              </div>
            </div>
          ) : null}

          {resumeLoading && <SkeletonList count={4} />}

          {!resumeLoading && !resumeResult && !resumeStructured && (
            <EmptyState
              title="No suggestions yet"
              text="Paste a job description and your resume text, then generate suggestions. You can also upload a resume to extract fields."
            />
          )}

          {resumeResult && (
            <div className="result-card">
              <h3>Tailored summary</h3>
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
              <p className="note">Model: {resumeResult.model_used} ({resumeResult.provider_used || 'unknown'}). Review every suggestion for accuracy before using it.</p>
            </div>
          )}
        </div>
      </div>

      <div className="divider" />
      <h3>Resume versions</h3>
      <p className="muted small">Saved versions are stored locally in your app database. Compare to see what changed.</p>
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
          <div className="grid-2">
            <div>
              <div className="k">Added lines</div>
              <ul className="list compact">{(resumeCompare.added_lines || []).length ? resumeCompare.added_lines.slice(0,20).map((x,i)=><li key={i}>{x}</li>) : <li>None</li>}</ul>
            </div>
            <div>
              <div className="k">Removed lines</div>
              <ul className="list compact">{(resumeCompare.removed_lines || []).length ? resumeCompare.removed_lines.slice(0,20).map((x,i)=><li key={i}>{x}</li>) : <li>None</li>}</ul>
            </div>
          </div>
        </div>
      )}

      {resumeVersionsLoading && <SkeletonList count={2} />}
      {!resumeVersionsLoading && !resumeVersionsErr && resumeVersions.length === 0 && (
        <EmptyState title="No resume versions saved" text="Upload or edit resume text, then save a version to keep a comparison history." />
      )}
      {!resumeVersionsLoading && !resumeVersionsErr && resumeVersions.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="table">
            <thead><tr><th>ID</th><th>Kind</th><th>Label</th><th>Source file</th><th>Target role</th><th>Created</th></tr></thead>
            <tbody>
              {resumeVersions.map((v) => (
                <tr key={v.id}><td>#{v.id}</td><td>{v.kind}</td><td>{v.label || '-'}</td><td>{v.source_filename || '-'}</td><td>{v.target_role || '-'}</td><td>{v.created_at ? new Date(v.created_at).toLocaleString() : '-'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
