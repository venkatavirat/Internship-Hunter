import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { EmptyState, ErrorMsg, PanelHeader } from '../src/components/Ui'

describe('shared UI components', () => {
  it('renders panel headers with optional action', () => {
    render(<PanelHeader eyebrow="Overview" title="Your workspace" description="Summary" />)
    expect(screen.getByText('Your workspace')).toBeTruthy()
    expect(screen.getByText('Summary')).toBeTruthy()
  })
  it('renders accessible error and empty states', () => {
    render(<ErrorMsg error="Something failed" />)
    expect(screen.getByRole('alert').textContent).toContain('Something failed')
    render(<EmptyState title="Nothing here" text="Try a search" />)
    expect(screen.getByText('Try a search')).toBeTruthy()
  })
})
