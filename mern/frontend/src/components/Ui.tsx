import { Article, CheckCircle, Info, LockKey, MagnifyingGlass, Sparkle, WarningCircle } from '@phosphor-icons/react'

export function ErrorMsg({ error }: any) {
  if (!error) return null
  return (
    <div className="message error body-5" role="alert">
      <WarningCircle size={20} weight="fill" aria-hidden="true" />
      <span>{error}</span>
    </div>
  )
}

export function SuccessMsg({ message }: any) {
  if (!message) return null
  return (
    <div className="message success body-5" role="status">
      <CheckCircle size={20} weight="fill" aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}

export function InfoMsg({ children }: any) {
  return (
    <div className="message info body-5">
      <Info size={20} aria-hidden="true" />
      <span>{children}</span>
    </div>
  )
}

export function EmptyState({ title = '', children = null, text = '', icon = Article }: any) {
  const Icon = icon
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true"><Icon size={28} /></span>
      <p className="title-3">{title}</p>
      {(children || text) && <p className="body-6">{children || text}</p>}
    </div>
  )
}

export function SkeletonList({ count = 3 }: any) {
  return (
    <div className="skeleton-list" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div className="skeleton-card" key={index}>
          <span className="skeleton-line skeleton-title" />
          <span className="skeleton-line skeleton-meta" />
          <span className="skeleton-line skeleton-body" />
        </div>
      ))}
    </div>
  )
}

export function PanelHeader({ eyebrow = '', title = '', description = '', action = null }: any) {
  return (
    <div className="panel-header">
      <div>
        {eyebrow && <p className="caption-3 eyebrow">{eyebrow}</p>}
        <h2 className="heading-5">{title}</h2>
        {description && <p className="body-6 panel-description">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export function AuthRequiredGate({
  title = 'Sign in to access this workspace',
  description = 'Your personal profile, Job Fit analysis, resume versions, and application tracker are protected by your account.',
  onSignIn,
  onDemoLogin,
  demoAvailable = false,
  onBrowseDiscover,
  authLoading = false,
}) {
  return (
    <div className="auth-gate">
      <div className="modal-icon" aria-hidden="true"><LockKey size={24} /></div>
      <h3 className="heading-5">{title}</h3>
      <p className="body-6 muted">{description}</p>
      <div className="btn-row">
        <button className="btn btn-primary" type="button" onClick={onSignIn} disabled={authLoading}>
          Sign in or create account
        </button>
        {demoAvailable && (
          <button className="btn btn-secondary" type="button" onClick={onDemoLogin} disabled={authLoading}>
            <Sparkle size={18} aria-hidden="true" />
            {authLoading ? 'Signing in...' : 'Try demo account (Dev)'}
          </button>
        )}
        {onBrowseDiscover && (
          <button className="btn btn-quiet" type="button" onClick={onBrowseDiscover}>
            <MagnifyingGlass size={18} aria-hidden="true" />
            Browse public Discover jobs
          </button>
        )}
      </div>
    </div>
  )
}
