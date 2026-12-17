import { Sparkle, Target } from '@phosphor-icons/react'
import { AuthRequiredGate, EmptyState, ErrorMsg, InfoMsg, PanelHeader, SkeletonList } from '../../components/Ui.jsx'
import { scoreClass } from '../../lib/format.js'

function ResultBlock({ title, items }) {
  if (!items?.length) return null
  return (
    <div className="result-block">
      <p className="section-title">{title}</p>
      <ul className="list body-6">
        {items.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}
      </ul>
    </div>
  )
}

export default function AnalyzePanel({ state }) {
  const {
    profile,
    jdText,
    setJdText,
    analyzeResume,
    setAnalyzeResume,
    analyzeSkills,
    setAnalyzeSkills,
    analyzeInterests,
    setAnalyzeInterests,
    analysis,
    analyzeLoading,
    analyzeErr,
    onAnalyze,
    saveAnalysisToTracker,
    currentUser,
    authChecking,
    demoAvailable,
    authLoading,
    openAuthModal,
    onDemoLogin,
    setTab,
  } = state

  if (!authChecking && !currentUser) {
    return (
      <section className="dashboard-panel">
        <PanelHeader
          eyebrow="Analyze match"
          title="Analyze job fit"
          description="Paste a job description and compare it against your profile and resume."
        />
        <AuthRequiredGate
          title="Sign in to run Job Fit analysis"
          description="Job Fit analysis evaluates opportunities against your personal profile and resume. Sign in or try the demo account to continue."
          onSignIn={() => openAuthModal('Sign in to analyze how well an internship matches your profile.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }

  const isDeterministic = Boolean(analysis && (analysis.ai_used === false || analysis.analysis_mode === 'deterministic'))

  function loadFromProfile() {
    setAnalyzeResume(profile?.resume_text || '')
    setAnalyzeSkills(profile?.skills || '')
    setAnalyzeInterests(profile?.interests || '')
  }

  return (
    <section className="dashboard-panel" aria-busy={analyzeLoading}>
      <PanelHeader
        eyebrow="Analyze match"
        title="Analyze job fit"
        description="Paste a job description and compare it against your profile and resume. Uses free AI when available, with an automatic rule-based fallback when AI is unavailable."
      />
      <ErrorMsg error={analyzeErr} />

      <div className="split">
        <form onSubmit={onAnalyze}>
          <div className="field">
            <label htmlFor="analyze-jd">Job description *</label>
            <textarea
              id="analyze-jd"
              value={jdText}
              onChange={(event) => setJdText(event.target.value)}
              placeholder="Paste the internship or job description here (requirements, preferred skills, responsibilities)..."
              required
              minLength={20}
            />
          </div>
          <div className="field">
            <div className="field-label-row">
              <label htmlFor="analyze-resume">Your resume / profile text</label>
              <button type="button" className="btn btn-quiet btn-sm" onClick={loadFromProfile}>
                Use saved profile
              </button>
            </div>
            <textarea
              id="analyze-resume"
              className="textarea-short"
              value={analyzeResume}
              onChange={(event) => setAnalyzeResume(event.target.value)}
              placeholder="Paste your resume text or summary..."
            />
            <p className="hint caption-3">
              Saved profile fields (education, projects, experience, certifications, and location preference) are also included automatically.
            </p>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="analyze-skills">Skills</label>
              <input
                id="analyze-skills"
                type="text"
                value={analyzeSkills}
                onChange={(event) => setAnalyzeSkills(event.target.value)}
                placeholder="Python, SQL, React"
              />
            </div>
            <div className="field">
              <label htmlFor="analyze-interests">Interests</label>
              <input
                id="analyze-interests"
                type="text"
                value={analyzeInterests}
                onChange={(event) => setAnalyzeInterests(event.target.value)}
                placeholder="backend, remote, data"
              />
            </div>
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={analyzeLoading || jdText.trim().length < 20}>
              {analyzeLoading ? 'Analyzing...' : 'Analyze match'}
            </button>
            {analysis && (
              <button className="btn btn-secondary" type="button" onClick={saveAnalysisToTracker}>
                Save to tracker
              </button>
            )}
          </div>
        </form>

        <div className="result-column" aria-live="polite">
          {analyzeLoading && (
            <div className="result-loading">
              <p className="title-3">Evaluating job description and profile fit...</p>
              <SkeletonList count={2} />
            </div>
          )}
          {!analysis && !analyzeLoading && (
            <EmptyState icon={Target} title="Your analysis will appear here">
              Paste a job description and run the analysis to see matched skills, gaps, weighted breakdown, and actionable recommendations.
            </EmptyState>
          )}
          {analysis && !analyzeLoading && (
            <div className="analysis-result">
              {analysis.warning && <InfoMsg>{analysis.warning}</InfoMsg>}

              <div className="score-wrap">
                <div className={`score ${scoreClass(analysis.suitability?.score ?? 0)}`}>
                  {analysis.suitability?.score ?? 0}
                </div>
                <div>
                  <div className="analyze-provenance-row">
                    <p className="score-label title-2">{analysis.suitability?.verdict || 'Match result'}</p>
                    <span className={`pill ${isDeterministic ? 'warn' : 'ok'}`}>
                      {isDeterministic ? 'Rule-based fallback' : 'AI-assisted'}
                    </span>
                  </div>
                  <p className="caption-3 muted">
                    {isDeterministic
                      ? `Method: ${analysis.model_used || 'deterministic_v3'} (no AI fabrication)`
                      : `Provider: ${analysis.provider_used || 'free AI'} · Model: ${analysis.model_used || 'unknown'}`}
                    {analysis.confidence_label ? ` · Confidence: ${analysis.confidence_label}` : ''}
                  </p>
                </div>
              </div>

              <div className="result-block">
                <p className="section-title">Role overview</p>
                <div className="kv body-6">
                  <div className="k">Title</div><div>{analysis.analysis?.role_title || '-'}</div>
                  <div className="k">Seniority</div><div>{analysis.analysis?.seniority || '-'}</div>
                </div>
                {analysis.analysis?.summary && <p className="body-6 result-summary">{analysis.analysis.summary}</p>}
              </div>

              {(analysis.analysis?.required_skills || []).length > 0 && (
                <div className="result-block">
                  <p className="section-title">Required skills</p>
                  <div className="tags">
                    {analysis.analysis.required_skills.map((skill, index) => (
                      <span className="tag caption-3" key={`${skill}-${index}`}>{skill}</span>
                    ))}
                  </div>
                </div>
              )}

              {(analysis.analysis?.preferred_skills || []).length > 0 && (
                <div className="result-block">
                  <p className="section-title">Preferred skills</p>
                  <div className="tags">
                    {analysis.analysis.preferred_skills.map((skill, index) => (
                      <span className="tag caption-3" key={`${skill}-${index}`}>{skill}</span>
                    ))}
                  </div>
                </div>
              )}

              <ResultBlock title="Extracted responsibilities" items={analysis.analysis?.responsibilities} />
              <ResultBlock title="Strengths" items={analysis.suitability?.strengths} />
              <ResultBlock title="Gaps & unknowns" items={analysis.suitability?.gaps} />
              <ResultBlock title="Recommendations" items={analysis.suitability?.recommendations} />
              <ResultBlock title="Relevant projects" items={analysis.relevant_projects} />
              <ResultBlock title="Relevant experience" items={analysis.relevant_experience} />
              <ResultBlock title="Eligibility checks" items={analysis.eligibility_concerns} />

              {(analysis.score_breakdown || []).length > 0 && (
                <details className="score-breakdown">
                  <summary>View weighted score breakdown</summary>
                  <div className="score-breakdown-list">
                    {analysis.score_breakdown.map((component) => (
                      <div className="breakdown-row" key={component.key}>
                        <strong>{component.label}</strong>
                        <span>{component.points_earned}/{component.points_possible} points · {component.status.replaceAll('_', ' ')}</span>
                        {component.notes?.length > 0 && <p>{component.notes.join(' ')}</p>}
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {(analysis.suitability?.skill_gap_analysis || []).length > 0 && (
                <div className="result-block">
                  <p className="section-title">Skill gap breakdown</p>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Skill</th><th>Status</th><th>Suggestion</th></tr></thead>
                      <tbody>
                        {analysis.suitability.skill_gap_analysis.map((gap, index) => (
                          <tr key={`${gap.skill}-${index}`}>
                            <td>{gap.skill}</td>
                            <td>{gap.status}</td>
                            <td>{gap.suggestion}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <p className="caption-3 muted result-footnote">
                <Sparkle size={16} aria-hidden="true" /> Advisory match estimate only. Review the original posting before applying.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
