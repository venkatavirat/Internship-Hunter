import {
  ArrowRight,
  CheckCircle,
  Database,
  FileText,
  ListChecks,
  LockKey,
  MagnifyingGlass,
  ShieldCheck,
  Sparkle,
  Target,
  UserCircle,
} from '@phosphor-icons/react'
import { Link } from 'react-router-dom'
import SiteFooter from '../components/SiteFooter.jsx'
import SiteHeader from '../components/SiteHeader.jsx'
import TaglineReveal from '../components/TaglineReveal.jsx'
import { useReveal } from '../hooks/useReveal.js'

const FEATURES = [
  {
    icon: MagnifyingGlass,
    title: 'Search three public job sources',
    body: 'Discover internships from Remotive, Arbeitnow, and Jobicy in one normalized feed—open to browse right away with no sign-in required.',
  },
  {
    icon: Target,
    title: 'Understand fit before applying',
    body: 'See a transparent match score breakdown, matched and missing skills, strengths, gaps, and a deterministic fallback when AI is unavailable.',
  },
  {
    icon: FileText,
    title: 'Extract, preview, and tailor resumes',
    body: 'Upload PDF, DOCX, or TXT resumes, edit extracted fields before saving, keep version history, and export profile-grounded PDF or DOCX files.',
  },
  {
    icon: ListChecks,
    title: 'Manage your full pipeline',
    body: 'Track roles from Interested through Applied, Assessment, Interview, and Offer with dates, notes, response-rate stats, and duplicate URL protection.',
  },
  {
    icon: UserCircle,
    title: 'Automated discovery with human review',
    body: 'Schedule discovery against your saved skills and location preferences, inspect why matches scored high, and explicitly approve roles into your tracker.',
  },
  {
    icon: LockKey,
    title: 'Free-first AI and backend key isolation',
    body: 'Provider keys stay on the server under strict zero-spend free-tier safeguards; the browser never receives API keys or secrets.',
  },
]

const STEPS = [
  {
    number: '01',
    icon: UserCircle,
    title: 'Save your profile',
    body: 'Add your skills, target roles, and resume text. Everything you save is ready for analysis and resume assistance.',
  },
  {
    number: '02',
    icon: MagnifyingGlass,
    title: 'Discover and compare',
    body: 'Search public job sources, open postings, and send a promising description into fit analysis.',
  },
  {
    number: '03',
    icon: ListChecks,
    title: 'Tailor and track',
    body: 'Generate truthful suggestions, save the role to your tracker, and update status as your application moves.',
  },
]

const BENEFITS = [
  'Fewer tabs, because search, fit review, resume work, and tracking share one workspace',
  'Clearer decisions, because scores are paired with strengths, gaps, and suggestions',
  'Safer claims, because resume assistance is instructed not to invent experience',
  'Less repeat typing, because a saved profile prefills the tools you use most',
]

const FAQS = [
  {
    question: 'Is Internship Hunter free to use?',
    answer: 'Yes. The app has no billing or paid tiers. Job discovery queries free public feeds, deterministic Job Fit scoring works offline with zero cost, and optional AI calls use free-tier provider limits on the backend.',
  },
  {
    question: 'Do I need an account to browse internships?',
    answer: 'No. Public Job Discovery works without signing in. Sign in with an account—or use the local development demo account when enabled—to run Job Fit analysis and save your profile, resumes, applications, and automation rules.',
  },
  {
    question: 'Where is my profile and tracker data stored?',
    answer: 'Local development uses SQLite in the project data folder, and hosted deployments support external PostgreSQL via DATABASE_URL. Personal workspace data is isolated per account.',
  },
  {
    question: 'Are AI match scores guaranteed?',
    answer: 'No. Match scores, breakdowns, and recommendations are advisory estimates grounded in your saved profile and the job description. Always read the original posting before applying.',
  },
  {
    question: 'Will the resume tool invent experience or submit applications for me?',
    answer: 'Never. Resume tailoring and PDF/DOCX exports stay grounded in your saved profile without fabricating credentials, and automation always stages discovered roles for explicit human review rather than auto-submitting.',
  },
  {
    question: 'Where do internship listings come from?',
    answer: 'Listings are fetched and deduplicated from Remotive, Arbeitnow, and Jobicy public APIs, preserving links back to each original posting.',
  },
  {
    question: 'What happens if an AI provider is unavailable or unconfigured?',
    answer: 'Job Fit analysis and automation automatically fall back to rule-based deterministic matching and label the output as rule-based fallback so core workflows remain usable.',
  },
  {
    question: 'Can the browser see backend API keys?',
    answer: 'No. Provider API keys and automation secrets are read exclusively on the backend and are never exposed to client code or status endpoints.',
  },
]

function PreviewWindow() {
  return (
    <div className="preview-window" role="img" aria-label="Workspace preview showing a discovered internship and a fit analysis panel">
      <div className="preview-bar">
        <span className="preview-dots" aria-hidden="true"><i /><i /><i /></span>
        <span className="caption-3">Workspace preview</span>
      </div>
      <div className="preview-body">
        <aside className="preview-sidebar" aria-hidden="true">
          <span className="preview-sidebar-item is-active"><MagnifyingGlass size={20} /></span>
          <span className="preview-sidebar-item"><Target size={20} /></span>
          <span className="preview-sidebar-item"><FileText size={20} /></span>
          <span className="preview-sidebar-item"><ListChecks size={20} /></span>
          <span className="preview-sidebar-item"><UserCircle size={20} /></span>
        </aside>
        <div className="preview-content">
          <div className="preview-heading">
            <div>
              <span className="caption-3">Discover</span>
              <p className="title-2">Internships for you</p>
            </div>
            <span className="preview-chip caption-3">3 sources</span>
          </div>
          <div className="preview-search" aria-hidden="true">
            <MagnifyingGlass size={18} />
            <span className="body-6">software engineering intern</span>
          </div>
          <article className="preview-job">
            <div className="preview-job-top">
              <div>
                <p className="title-3">Backend engineering intern</p>
                <p className="caption-3">Northstar Labs · Remote</p>
              </div>
              <span className="preview-chip caption-3">New</span>
            </div>
            <div className="preview-tags">
              <span className="caption-3">Python</span>
              <span className="caption-3">SQL</span>
              <span className="caption-3">FastAPI</span>
            </div>
            <div className="preview-job-actions">
              <span className="preview-action caption-3">Analyze fit</span>
              <span className="preview-action preview-action-muted caption-3">Save to tracker</span>
            </div>
          </article>
          <div className="preview-analysis">
            <div className="preview-score" aria-hidden="true">
              <span className="heading-5">82</span>
              <span className="caption-3">fit</span>
            </div>
            <div>
              <p className="title-4">Strengths and gaps, side by side</p>
              <div className="preview-bars" aria-hidden="true">
                <span /><span /><span />
              </div>
              <p className="caption-3">Review the role before you apply</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function LandingPage() {
  useReveal()

  return (
    <>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <SiteHeader />
      <main id="main-content">
        <section className="hero">
          <div className="container hero-grid">
            <div className="hero-copy" data-reveal>
              <p className="eyebrow caption-3"><span className="eyebrow-dot" aria-hidden="true" />Internship search workspace</p>
              <h1 className="heading-1 hero-title">Find the right internships and know why they fit.</h1>
              <p className="body-3 hero-subtitle">
                Search public job sources, review AI fit analysis, tailor truthful resume language, and keep every application in one place.
              </p>
              <div className="hero-actions">
                <Link className="btn btn-primary btn-lg" to="/app">
                  Open the workspace <ArrowRight size={20} aria-hidden="true" />
                </Link>
                <Link className="btn btn-secondary btn-lg" to="/app?tab=discover">
                  Browse public jobs
                </Link>
              </div>
              <p className="hero-proof caption-2">
                <CheckCircle size={18} weight="fill" aria-hidden="true" />
                Browse Remotive, Arbeitnow, and Jobicy publicly—sign in when ready to save and analyze.
              </p>
            </div>
            <div className="hero-visual" data-reveal>
              <PreviewWindow />
            </div>
          </div>
        </section>

        <section className="source-strip" aria-label="Integrated services">
          <div className="container source-strip-inner">
            <p className="caption-3">Built around services you already use</p>
            <div className="source-list">
              <span className="source-item title-4"><GlobeShield /> Remotive</span>
              <span className="source-item title-4"><GlobeShield /> Arbeitnow</span>
              <span className="source-item title-4"><GlobeShield /> Jobicy</span>
              <span className="source-item title-4"><Sparkle size={20} aria-hidden="true" /> Free-tier AI + Rule Fallback</span>
              <span className="source-item title-4"><ShieldCheck size={20} aria-hidden="true" /> Account-scoped sessions</span>
            </div>
          </div>
        </section>

        <section id="features" className="section section-features">
          <div className="container">
            <div className="section-heading" data-reveal>
              <p className="eyebrow caption-3">Features</p>
              <h2 className="heading-2">One workspace for the whole search.</h2>
              <p className="body-3 section-intro">
                Each tool handles one part of the internship search, and the results stay connected when you move to the next step.
              </p>
            </div>
            <div className="feature-grid">
              {FEATURES.map((feature) => {
                const Icon = feature.icon
                return (
                  <article className="feature-card" key={feature.title} data-reveal>
                    <span className="feature-icon" aria-hidden="true"><Icon size={24} /></span>
                    <h3 className="title-2">{feature.title}</h3>
                    <p className="body-6">{feature.body}</p>
                  </article>
                )
              })}
            </div>
          </div>
        </section>

        <TaglineReveal />

        <section id="how-it-works" className="section section-steps">
          <div className="container">
            <div className="section-heading" data-reveal>
              <p className="eyebrow caption-3">How it works</p>
              <h2 className="heading-2">From first search to tracked application.</h2>
              <p className="body-3 section-intro">Use the tools in order, or open any one of them on its own.</p>
            </div>
            <div className="step-grid">
              {STEPS.map((step) => {
                const Icon = step.icon
                return (
                  <article className="step-card" key={step.number} data-reveal>
                    <div className="step-top">
                      <span className="step-number caption-3">{step.number}</span>
                      <span className="step-icon" aria-hidden="true"><Icon size={24} /></span>
                    </div>
                    <h3 className="title-2">{step.title}</h3>
                    <p className="body-6">{step.body}</p>
                  </article>
                )
              })}
            </div>
          </div>
        </section>

        <section className="section section-benefits">
          <div className="container benefits-grid">
            <div data-reveal>
              <p className="eyebrow caption-3">Benefits</p>
              <h2 className="heading-3">Spend less time organizing your search.</h2>
              <p className="body-3 benefits-intro">
                The workspace keeps your inputs close to your decisions, so you can move from a posting to a clear next step without losing context.
              </p>
            </div>
            <ul className="benefit-list" data-reveal>
              {BENEFITS.map((benefit) => (
                <li className="benefit-item" key={benefit}>
                  <span className="benefit-check" aria-hidden="true"><CheckCircle size={22} weight="fill" /></span>
                  <span className="body-4">{benefit}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="section section-previews">
          <div className="container">
            <div className="section-heading" data-reveal>
              <p className="eyebrow caption-3">Product previews</p>
              <h2 className="heading-3">See the steps before you start.</h2>
            </div>
            <div className="preview-grid">
              <article className="mini-preview" data-reveal>
                <div className="mini-preview-top">
                  <MagnifyingGlass size={22} aria-hidden="true" />
                  <span className="caption-3">Discover</span>
                </div>
                <p className="title-3">Search once, read results from three sources</p>
                <div className="mini-result"><span /><span /></div>
                <div className="mini-result"><span /><span /></div>
                <div className="mini-result"><span /><span /></div>
              </article>
              <article className="mini-preview" data-reveal>
                <div className="mini-preview-top">
                  <Target size={22} aria-hidden="true" />
                  <span className="caption-3">Analyze match</span>
                </div>
                <p className="title-3">Review the score and the reasoning behind it</p>
                <div className="mini-analysis">
                  <div className="mini-score"><span className="title-2">82</span></div>
                  <div className="mini-lines"><span /><span /><span /></div>
                </div>
              </article>
              <article className="mini-preview" data-reveal>
                <div className="mini-preview-top">
                  <ListChecks size={22} aria-hidden="true" />
                  <span className="caption-3">Tracker</span>
                </div>
                <p className="title-3">Move each role from Interested to Offer</p>
                <div className="mini-tracker">
                  <span className="caption-3">Interested</span><span className="caption-3">Applied</span><span className="caption-3">Interview</span>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section id="faq" className="section section-faq">
          <div className="container faq-grid">
            <div data-reveal>
              <p className="eyebrow caption-3">FAQ</p>
              <h2 className="heading-3">Questions worth answering first.</h2>
              <p className="body-3 benefits-intro">If something is unclear, read these answers before you open the workspace.</p>
            </div>
            <div className="faq-list" data-reveal>
              {FAQS.map((item) => (
                <details className="faq-item" key={item.question}>
                  <summary className="title-3">
                    {item.question}
                    <span className="faq-icon" aria-hidden="true">+</span>
                  </summary>
                  <p className="body-6">{item.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="section section-final-cta">
          <div className="container final-cta" data-reveal>
            <Sparkle size={28} aria-hidden="true" />
            <h2 className="heading-2">Ready for a clearer internship search?</h2>
            <p className="body-3">Open the workspace, save your profile, and start with one role.</p>
            <Link className="btn btn-primary btn-lg" to="/app">
              Open the workspace <ArrowRight size={20} aria-hidden="true" />
            </Link>
            <p className="caption-3">No built in billing or card collection.</p>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}

function GlobeShield() {
  return <Database size={20} aria-hidden="true" />
}
