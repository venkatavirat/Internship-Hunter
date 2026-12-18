import { Link } from 'react-router-dom'

export default function Brand({ compact = false, to = '/', tone = 'default' }) {
  return (
    <Link className={`brand ${compact ? 'brand-compact' : ''} brand-${tone}`} to={to} aria-label="Internship Hunter home">
      <span className="brand-mark" aria-hidden="true">
        <span className="brand-mark-glyph">IH</span>
      </span>
      <span className="brand-wordmark">
        Internship <span className="brand-wordmark-accent">Hunter</span>
      </span>
    </Link>
  )
}
