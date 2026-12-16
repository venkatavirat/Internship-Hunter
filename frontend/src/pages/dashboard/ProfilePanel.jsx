import { UserCircle } from '@phosphor-icons/react'
import { ErrorMsg, PanelHeader, SuccessMsg } from '../../components/Ui.jsx'

export default function ProfilePanel({ state }) {
  const {
    profile,
    setProfile,
    profileMsg,
    profileErr,
    profileSaving,
    onSaveProfile,
  } = state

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

      <form onSubmit={onSaveProfile}>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="profile-name">Name</label>
            <input id="profile-name" type="text" value={profile.name} onChange={(event) => update('name', event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="profile-email">Email</label>
            <input id="profile-email" type="email" value={profile.email} onChange={(event) => update('email', event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="profile-phone">Phone</label>
            <input id="profile-phone" type="text" value={profile.phone || ''} onChange={(event) => update('phone', event.target.value)} placeholder="+91..." />
          </div>
          <div className="field">
            <label htmlFor="profile-location">Preferred location</label>
            <input id="profile-location" type="text" value={profile.location} onChange={(event) => update('location', event.target.value)} placeholder="Remote / Pune / ..." />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="profile-links">Links (portfolio / LinkedIn / GitHub)</label>
            <input id="profile-links" type="text" value={profile.links || ''} onChange={(event) => update('links', event.target.value)} placeholder="https://..." />
          </div>
          <div className="field">
            <label htmlFor="profile-skills">Skills (comma or line separated)</label>
            <textarea id="profile-skills" value={profile.skills} onChange={(event) => update('skills', event.target.value)} placeholder={'Python\nSQL\nReact'} />
          </div>
          <div className="field">
            <label htmlFor="profile-interests">Interests / target roles</label>
            <textarea id="profile-interests" value={profile.interests} onChange={(event) => update('interests', event.target.value)} placeholder="Backend internships, data roles..." />
          </div>
          <div className="field">
            <label htmlFor="profile-education">Education</label>
            <textarea id="profile-education" value={profile.education} onChange={(event) => update('education', event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="profile-certifications">Certifications</label>
            <textarea id="profile-certifications" value={profile.certifications || ''} onChange={(event) => update('certifications', event.target.value)} />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="profile-projects">Projects</label>
            <textarea id="profile-projects" value={profile.projects || ''} onChange={(event) => update('projects', event.target.value)} placeholder="One project per line: name - what you built - impact" />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="profile-experience">Experience</label>
            <textarea id="profile-experience" value={profile.experience || ''} onChange={(event) => update('experience', event.target.value)} placeholder="Internships/jobs/volunteering with dates and outcomes" />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="profile-resume">Base resume text</label>
            <textarea id="profile-resume" value={profile.resume_text} onChange={(event) => update('resume_text', event.target.value)} placeholder="Paste your resume text here..." />
            <p className="note">This is used by the AI tools when you leave their resume fields empty.</p>
          </div>
        </div>

        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn" type="submit" disabled={profileSaving}>
            <UserCircle size={18} aria-hidden="true" />
            {profileSaving ? 'Saving...' : 'Save profile'}
          </button>
        </div>
      </form>
    </section>
  )
}
