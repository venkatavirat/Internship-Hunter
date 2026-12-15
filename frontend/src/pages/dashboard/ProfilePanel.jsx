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
        description="Save the details you want the workspace to reuse. AI tools prefill from this profile when their fields are empty."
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
        </div>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="profile-location">Location</label>
            <input
              id="profile-location"
              type="text"
              value={profile.location}
              onChange={(event) => update('location', event.target.value)}
              placeholder="City, country, or remote"
            />
          </div>
          <div className="field">
            <label htmlFor="profile-education">Education</label>
            <input
              id="profile-education"
              type="text"
              value={profile.education}
              onChange={(event) => update('education', event.target.value)}
              placeholder="Degree, school, year"
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="profile-skills">Skills</label>
          <input
            id="profile-skills"
            type="text"
            value={profile.skills}
            onChange={(event) => update('skills', event.target.value)}
            placeholder="Python, JavaScript, SQL, React"
          />
        </div>
        <div className="field">
          <label htmlFor="profile-interests">Interests / target roles</label>
          <input
            id="profile-interests"
            type="text"
            value={profile.interests}
            onChange={(event) => update('interests', event.target.value)}
            placeholder="Backend internships, data engineering, product"
          />
        </div>
        <div className="field">
          <label htmlFor="profile-resume">Resume text</label>
          <textarea
            id="profile-resume"
            className="textarea-tall"
            value={profile.resume_text}
            onChange={(event) => update('resume_text', event.target.value)}
            placeholder="Paste your resume text here..."
          />
          <p className="hint caption-3">You can extract text from a PDF in the Resume Assist tab.</p>
        </div>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" disabled={profileSaving}>
            {profileSaving ? 'Saving...' : 'Save profile'}
          </button>
          <p className="caption-3 muted profile-storage">
            <UserCircle size={16} aria-hidden="true" />
            Stored by the configured backend database.
          </p>
        </div>
      </form>
    </section>
  )
}
