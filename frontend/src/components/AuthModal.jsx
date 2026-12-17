import { useEffect, useRef } from 'react'
import { LockKey, Sparkle, X } from '@phosphor-icons/react'
import { ErrorMsg } from './Ui.jsx'

export default function AuthModal({
  authMode,
  setAuthMode,
  authEmail,
  setAuthEmail,
  authPass,
  setAuthPass,
  authError,
  authPrompt,
  authLoading,
  demoAvailable,
  onSubmitAuth,
  onDemoLogin,
  onClose,
}) {
  const emailInputRef = useRef(null)
  const isRegister = authMode === 'register'

  useEffect(() => {
    emailInputRef.current?.focus()
  }, [authMode])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.()
      }}
    >
      <form
        className="modal"
        onSubmit={onSubmitAuth}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sign-in-title"
      >
        <div className="modal-header-row">
          <div className="modal-icon" aria-hidden="true"><LockKey size={24} /></div>
          <button
            className="icon-button modal-close"
            type="button"
            aria-label="Close sign-in dialog"
            onClick={onClose}
            disabled={authLoading}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <h2 id="sign-in-title" className="heading-5">
          {isRegister ? 'Create your account' : 'Sign in to Internship Hunter'}
        </h2>
        <p className="body-6 modal-description">
          {authPrompt || 'Sign in to run Job Fit analysis, save your career profile, tailor resumes, and track applications. Job Discovery remains open without an account.'}
        </p>

        <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={!isRegister}
            className={`btn btn-sm ${!isRegister ? 'btn-primary' : 'btn-quiet'}`}
            onClick={() => setAuthMode('login')}
            disabled={authLoading}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isRegister}
            className={`btn btn-sm ${isRegister ? 'btn-primary' : 'btn-quiet'}`}
            onClick={() => setAuthMode('register')}
            disabled={authLoading}
          >
            Create account
          </button>
        </div>

        <ErrorMsg error={authError} />

        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            ref={emailInputRef}
            type="email"
            value={authEmail}
            onChange={(event) => setAuthEmail(event.target.value)}
            autoComplete="email"
            placeholder="you@university.edu"
            required
          />
        </div>
        <div className="field">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            value={authPass}
            onChange={(event) => setAuthPass(event.target.value)}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            minLength={isRegister ? 8 : 1}
            placeholder={isRegister ? 'At least 8 characters' : 'Enter your password'}
            required
          />
        </div>

        <button className="btn btn-primary btn-full" type="submit" disabled={authLoading}>
          {authLoading ? (isRegister ? 'Creating account...' : 'Signing in...') : (isRegister ? 'Create account' : 'Sign in')}
        </button>

        {demoAvailable && (
          <>
            <div className="auth-divider"><span>or</span></div>
            <button
              className="btn btn-secondary btn-full"
              type="button"
              onClick={onDemoLogin}
              disabled={authLoading}
            >
              <Sparkle size={18} aria-hidden="true" />
              Continue with demo account (Dev)
            </button>
          </>
        )}

        <p className="caption-3 modal-footnote">
          Your session stays signed in using a secure HTTP-only cookie until you sign out or the session expires.
        </p>
      </form>
    </div>
  )
}
