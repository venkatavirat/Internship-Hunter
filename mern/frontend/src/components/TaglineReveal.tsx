import { useEffect, useRef } from 'react'

const LINES = [
  'Know where to apply next,',
  'and why that role fits you.',
]

export default function TaglineReveal() {
  const rootRef = useRef<HTMLHeadingElement | null>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    const words = Array.from(root.querySelectorAll<HTMLElement>('[data-tagline-word]'))
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (reduced || !('IntersectionObserver' in window)) {
      words.forEach((word) => word.classList.add('is-active'))
      return undefined
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return
          entry.target.classList.add('is-active')
          observer.unobserve(entry.target)
        })
      },
      { threshold: 0.9, rootMargin: '0px 0px -96px 0px' },
    )

    words.forEach((word) => observer.observe(word))
    return () => observer.disconnect()
  }, [])

  return (
    <section className="tagline-section" data-reveal>
      <h2 className="heading-3 tagline" ref={rootRef} aria-label={`${LINES[0]} ${LINES[1]}`}>
        {LINES.map((line, lineIndex) => (
          <span className="tagline-line" key={line}>
            {line.split(' ').map((word, wordIndex) => (
              <span className="tagline-word" data-tagline-word key={`${lineIndex}-${wordIndex}-${word}`}>
                {word}
                {wordIndex < line.split(' ').length - 1 ? ' ' : ''}
              </span>
            ))}
          </span>
        ))}
      </h2>
    </section>
  )
}
