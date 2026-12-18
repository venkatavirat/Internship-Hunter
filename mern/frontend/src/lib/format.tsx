export function scoreClass(score) {
  if (score >= 70) return 'good'
  if (score >= 45) return 'mid'
  return 'low'
}

export function formatDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10)
  return date.toLocaleDateString()
}
