import { useEffect, useRef } from 'react'
import { LockKey } from '@phosphor-icons/react'
import { ErrorMsg } from './Ui.jsx'

export default function AuthModal({
  authUser,
  setAuthUser,
  authPass,
  setAuthPass,
  authError,
  authLoading,
  onSubmitAuth,
}) {
  const userInputRef = useRef(null)

  useEffect(() => {
    userInputRef.current?.focus()
  }, [])

  return (
    <div className="modal-backdrop">
      <form className="modal" onSubmit={onSubmitAuth} role="dialog" aria-modal="true" aria-labelledby="sign-in-title">
        <div className="modal-icon" aria-hidden="true"><LockKey size={24} /></div>
        <h2 id="sign-in-title" className="heading-5">Sign in</h2>
        <p className="body-6 modal-description">This deployment requires credentials to view and store your data.</p>
        <ErrorMsg error={authError} />
        <div className="field">
          <label htmlFor="auth-username">Username</label>
          <input
            id="auth-username"
            ref={userInputRef}
            type="text"
            value={authUser}
            onChange={(event) => setAuthUser(event.target.value)}
            autoComplete="username"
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
            autoComplete="current-password"
            required
          />
        </div>
        <button className="btn btn-primary btn-full" type="submit" disabled={authLoading}>
          {authLoading ? 'Signing in...' : 'Sign in'}
        </button>
        <p className="caption-3 modal-footnote">Credentials stay in this browser tab. Refreshing the page signs you out.</p>
      </form>
    </div>
  )
}
