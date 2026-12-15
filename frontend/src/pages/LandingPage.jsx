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
    title: 'Search public job sources',
    body: 'Discover internships from Remotive and Arbeitnow with one query, then open the original posting when you find a role worth reading.',
  },
  {
    icon: Target,
    title: 'Understand fit before applying',
    body: 'See a suitability score, strengths, gaps, and recommended next steps for each job description you review.',
  },
  {
    icon: FileText,
    title: 'Tailor honest resume language',
    body: 'Get job specific summary ideas, bullet suggestions, and keywords that stay within the experience you actually have.',
  },
  {
    icon: ListChecks,
    title: 'Keep an application trail',
    body: 'Save roles, move them through status changes, and add notes in one tracker that stays ready for your next session.',
  },
  {
    icon: UserCircle,
    title: 'Reuse one saved profile',
    body: 'Store your skills, interests, and resume text once, then let the workspace prefill the tools that need them.',
  },
  {
    icon: LockKey,
    title: 'Keep provider keys on the backend',
    body: 'Set your Gemini key in server environment configuration. The browser never receives the key.',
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
    answer: 'The app has no built in billing or card collection. Job discovery uses free public endpoints. AI features require a Gemini API key configured in the backend.',
  },
  {
    question: 'Do I need an account?',
    answer: 'Local runs do not require an account. A public deployment can enable optional Basic access, and you will see a sign in panel when it is enabled.',
  },
  {
    question: 'Where is my profile and tracker data stored?',
    answer: 'Local development uses SQLite in the project data folder. A hosted deployment should use an external Postgres database because serverless filesystems are not durable.',
  },
  {
    question: 'Are AI match scores guaranteed?',
    answer: 'No. Scores and suggestions are advisory. Read the original job posting and verify every claim before you apply.',
  },
  {
    question: 'Will the resume tool invent experience?',
    answer: 'No. The assistant prompt forbids fabricated experience, credentials, and claims. You should still review every suggestion before using it.',
  },
  {
    question: 'Where do internship listings come from?',
    answer: 'Listings come from the public Remotive and Arbeitnow job endpoints, with results normalized into a single list.',
  },
  {
    question: 'Can the browser see my Gemini key?',
    answer: 'No. The key is read from server environment configuration and used only by the backend when it calls the AI provider.',
  },
  {
    question: 'Can this app be deployed on Vercel?',
    answer: 'The repository includes a Vercel Services configuration for the Vite frontend and FastAPI backend. Production persistence needs an external Postgres URL.',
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
            <span className="preview-chip caption-3">2 sources</span>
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
              </div>
              <p className="hero-proof caption-2">
                <CheckCircle size={18} weight="fill" aria-hidden="true" />
                Works with free public job sources and your own Gemini key.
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
              <span className="source-item title-4"><Sparkle size={20} aria-hidden="true" /> Gemini API</span>
              <span className="source-item title-4"><ShieldCheck size={20} aria-hidden="true" /> Optional access control</span>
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
                <p className="title-3">Search once, read results from two sources</p>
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
                <p className="title-3">Move each role from saved to applied</p>
                <div className="mini-tracker">
                  <span className="caption-3">Saved</span><span className="caption-3">Applied</span><span className="caption-3">Interview</span>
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
