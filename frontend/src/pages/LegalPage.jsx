import { Link } from 'react-router-dom'
import SiteFooter from '../components/SiteFooter.jsx'
import SiteHeader from '../components/SiteHeader.jsx'

const CONTENT = {
  privacy: {
    title: 'Privacy',
    intro: 'This page explains what Internship Hunter processes when you use the workspace.',
    sections: [
      {
        heading: 'Information you enter',
        body: 'You choose what to add to your profile, job descriptions, resume text, and application tracker. The app sends this information to its own backend when you save or analyze it.',
      },
      {
        heading: 'External requests',
        body: 'Job discovery requests public listings from Remotive, Arbeitnow, and Jobicy. When you run an AI-enabled feature, the backend sends the submitted job or resume text to your configured free-tier AI provider (or runs rule-based matching locally if unavailable).',
      },
      {
        heading: 'Storage',
        body: 'Local development stores profile and tracker data in SQLite on your machine. Hosted deployments need an external database because serverless filesystems are not durable. Check your deployment configuration for its storage location.',
      },
      {
        heading: 'Your choices',
        body: 'You can edit or delete profile and tracker entries in the workspace. You can remove uploaded files before submitting them, and you can stop using the app at any time.',
      },
      {
        heading: 'Account sessions',
        body: 'Personal profile, resume, tracker, and automation data are scoped to your account and authenticated with HTTP-only session cookies so browser scripts cannot read session tokens.',
      },
    ],
  },
  terms: {
    title: 'Terms',
    intro: 'These terms describe the limits of this open source tool.',
    sections: [
      {
        heading: 'Advisory output',
        body: 'Fit scores, skill gap suggestions, and resume language are advisory. Verify every claim and every job detail before you apply.',
      },
      {
        heading: 'Your responsibility',
        body: 'You are responsible for the information you submit, the credentials you configure, and how you use the output. Do not submit content you are not allowed to share.',
      },
      {
        heading: 'No warranty',
        body: 'The software is provided as is. Job sources and AI providers can change or become unavailable without notice.',
      },
      {
        heading: 'Deployment settings',
        body: 'A deployment owner controls access credentials, environment variables, and data storage. Review those settings before using a hosted instance for personal information.',
      },
    ],
  },
}

export default function LegalPage({ kind }) {
  const page = CONTENT[kind] || CONTENT.privacy

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <SiteHeader />
      <main id="main-content" className="legal container">
        <article className="legal-card">
          <p className="eyebrow caption-3">Internship Hunter</p>
          <h1 className="heading-2">{page.title}</h1>
          <p className="body-3 legal-intro">{page.intro}</p>
          {page.sections.map((section) => (
            <section className="legal-section" key={section.heading}>
              <h2 className="title-2">{section.heading}</h2>
              <p className="body-6">{section.body}</p>
            </section>
          ))}
          <Link className="text-link body-5" to="/">Return to overview</Link>
        </article>
      </main>
      <SiteFooter />
    </>
  )
}
