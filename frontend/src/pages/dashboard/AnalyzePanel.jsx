import { Sparkle, Target } from '@phosphor-icons/react'
import { AuthRequiredGate, EmptyState, ErrorMsg, PanelHeader, SkeletonList } from '../../components/Ui.jsx'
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

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Analyze match"
        title="Analyze job fit"
        description="Paste a job description and your profile. The AI extracts requirements, scores suitability, and identifies gaps."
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
              placeholder="Paste the internship or job description here..."
              required
              minLength={20}
            />
          </div>
          <div className="field">
            <label htmlFor="analyze-resume">Your resume / profile text</label>
            <textarea
              id="analyze-resume"
              className="textarea-short"
              value={analyzeResume}
              onChange={(event) => setAnalyzeResume(event.target.value)}
              placeholder="Paste your resume text or summary..."
            />
            <p className="hint caption-3">Save your resume in the Profile tab to reuse it here.</p>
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
                placeholder="backend, data, product"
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

        <div className="result-column">
          {analyzeLoading && (
            <div className="result-loading">
              <p className="title-3">Analyzing with AI...</p>
              <SkeletonList count={2} />
            </div>
          )}
          {!analysis && !analyzeLoading && (
            <EmptyState icon={Target} title="Your analysis will appear here">
              Add a job description, then run the analysis to see the result.
            </EmptyState>
          )}
          {analysis && !analyzeLoading && (
            <div className="analysis-result">
              <div className="score-wrap">
                <div className={`score ${scoreClass(analysis.suitability?.score ?? 0)}`}>
                  {analysis.suitability?.score ?? 0}
                </div>
                <div>
                  <p className="score-label title-2">{analysis.suitability?.verdict || 'Match result'}</p>
                  <p className="caption-3 muted">Model: {analysis.model_used || 'unknown'}</p>
                </div>
              </div>

              <div className="result-block">
                <p className="section-title">Role</p>
                <div className="kv body-6">
                  <div className="k">Title</div><div>{analysis.analysis?.role_title || '-'}</div>
                  <div className="k">Seniority</div><div>{analysis.analysis?.seniority || '-'}</div>
                </div>
                {analysis.analysis?.summary && <p className="body-6 result-summary">{analysis.analysis.summary}</p>}
              </div>

              <div className="result-block">
                <p className="section-title">Required skills</p>
                <div className="tags">
                  {(analysis.analysis?.required_skills || []).map((skill, index) => (
                    <span className="tag caption-3" key={`${skill}-${index}`}>{skill}</span>
                  ))}
                </div>
              </div>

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

              <ResultBlock title="Strengths" items={analysis.suitability?.strengths} />
              <ResultBlock title="Gaps" items={analysis.suitability?.gaps} />
              <ResultBlock title="Recommendations" items={analysis.suitability?.recommendations} />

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
                <Sparkle size={16} aria-hidden="true" /> Review the original posting before you apply.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
