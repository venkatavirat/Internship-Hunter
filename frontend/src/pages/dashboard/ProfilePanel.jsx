import { Briefcase, FileText, UserCircle } from '@phosphor-icons/react'
import { AuthRequiredGate, ErrorMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'

export default function ProfilePanel({ state }) {
  const {
    profile,
    setProfile,
    profileMsg,
    profileErr,
    profileSaving,
    onSaveProfile,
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
          eyebrow="Profile"
          title="Your profile"
          description="Save your education, skills, projects, and resume text for personalized matching."
        />
        <AuthRequiredGate
          title="Sign in to manage your career profile"
          description="Your profile information is private to your account. Sign in to edit and save your details."
          onSignIn={() => openAuthModal('Sign in to view and save your career profile.')}
          onDemoLogin={onDemoLogin}
          demoAvailable={demoAvailable}
          onBrowseDiscover={() => setTab('discover')}
          authLoading={authLoading}
        />
      </section>
    )
  }
  const fields = [profile.name, profile.email, profile.location, profile.education, profile.skills, profile.interests, profile.resume_text]
  const completeness = Math.round((fields.filter((value) => String(value || '').trim()).length / fields.length) * 100)

  function update(field, value) {
    setProfile((previous) => ({ ...previous, [field]: value }))
  }

  return (
    <section className="dashboard-panel">
      <PanelHeader
        eyebrow="Profile"
        title="Your profile"
        description="Save the details you want the workspace to reuse. AI tools prefill from this profile when their fields are empty. Review any extracted resume data before saving."
      />
      <ErrorMsg error={profileErr} />
      <SuccessMsg message={profileMsg} />
      <div className="profile-completeness" aria-label={`Profile ${completeness}% complete`}>
        <div><strong>{completeness}% complete</strong><span>{completeness === 100 ? 'Your core profile is ready.' : 'Add evidence for stronger matching and resume downloads.'}</span></div>
        <progress max="100" value={completeness} aria-label="Profile completeness" />
      </div>

      <form onSubmit={onSaveProfile}>
        <div className="grid-2">
          <fieldset className="profile-section">
            <legend><UserCircle size={17} aria-hidden="true" /> Contact details</legend>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="profile-name">Name</label>
                <input id="profile-name" type="text" autoComplete="name" value={profile.name} onChange={(event) => update('name', event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="profile-email">Email</label>
                <input id="profile-email" type="email" autoComplete="email" value={profile.email} onChange={(event) => update('email', event.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="profile-phone">Phone</label>
                <input id="profile-phone" type="tel" autoComplete="tel" value={profile.phone || ''} onChange={(event) => update('phone', event.target.value)} placeholder="+91..." />
              </div>
              <div className="field">
                <label htmlFor="profile-location">Preferred location</label>
                <input id="profile-location" type="text" value={profile.location} onChange={(event) => update('location', event.target.value)} placeholder="Remote / Pune / ..." />
              </div>
              <div className="field full-width">
                <label htmlFor="profile-links">Portfolio and professional links</label>
                <input id="profile-links" type="text" value={profile.links || ''} onChange={(event) => update('links', event.target.value)} placeholder="https://..." />
                <p className="field-help">Add your portfolio, LinkedIn, GitHub, or other relevant links.</p>
              </div>
            </div>
          </fieldset>

          <fieldset className="profile-section">
            <legend><Briefcase size={17} aria-hidden="true" /> Career details</legend>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="profile-skills">Skills</label>
                <textarea id="profile-skills" value={profile.skills} onChange={(event) => update('skills', event.target.value)} placeholder={'Python\nSQL\nReact'} />
                <p className="field-help">Separate skills with commas or new lines.</p>
              </div>
              <div className="field">
                <label htmlFor="profile-interests">Interests and target roles</label>
                <textarea id="profile-interests" value={profile.interests} onChange={(event) => update('interests', event.target.value)} placeholder="Backend internships, data roles..." />
              </div>
              <div className="field">
                <label htmlFor="profile-education">Education</label>
                <textarea id="profile-education" value={profile.education} onChange={(event) => update('education', event.target.value)} placeholder="Degree, institution, dates..." />
              </div>
              <div className="field">
                <label htmlFor="profile-certifications">Certifications</label>
                <textarea id="profile-certifications" value={profile.certifications || ''} onChange={(event) => update('certifications', event.target.value)} placeholder="Relevant certifications..." />
              </div>
              <div className="field full-width">
                <label htmlFor="profile-projects">Projects</label>
                <textarea id="profile-projects" value={profile.projects || ''} onChange={(event) => update('projects', event.target.value)} placeholder="One project per line: name - what you built - impact" />
              </div>
              <div className="field full-width">
                <label htmlFor="profile-experience">Experience</label>
                <textarea id="profile-experience" value={profile.experience || ''} onChange={(event) => update('experience', event.target.value)} placeholder="Internships/jobs/volunteering with dates and outcomes" />
              </div>
            </div>
          </fieldset>

          <fieldset className="profile-section">
            <legend><FileText size={17} aria-hidden="true" /> Resume source</legend>
            <div className="field">
              <label htmlFor="profile-resume">Base resume text</label>
              <textarea id="profile-resume" value={profile.resume_text} onChange={(event) => update('resume_text', event.target.value)} placeholder="Paste your resume text here..." />
              <p className="field-help">Used to prefill analysis and resume tools. Keep this factual and review any generated suggestions.</p>
            </div>
          </fieldset>
        </div>

        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn btn-primary" type="submit" disabled={profileSaving}>
            <UserCircle size={18} aria-hidden="true" />
            {profileSaving ? 'Saving...' : 'Save profile'}
          </button>
        </div>
      </form>
    </section>
  )
}
