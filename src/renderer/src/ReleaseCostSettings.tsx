import { useEffect, useState } from 'react'
import type { ReleaseCost } from '../../shared/release'

/** Settings: the running Claude API cost of each release (R6), from the usage log. */
export function ReleaseCostSettings() {
  const [costs, setCosts] = useState<ReleaseCost[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.elynt.releases.costs().then(setCosts, (e: unknown) => setError(String(e)))
  }, [])

  return (
    <section className="settings-block">
      <h2>Claude cost per release</h2>
      <p className="settings-help">
        What the Release Assistant’s drafts, coaching and check-ins have cost on your Anthropic key so far.
      </p>
      {error && <p className="error">{error}</p>}
      {costs?.length === 0 && <p className="settings-help">No releases yet.</p>}
      {costs?.map((c) => (
        <div key={c.releaseId} className="settings-row">
          <div>
            <div className="settings-label">{c.trackTitle}</div>
            <div className="settings-help">
              Release day {c.releaseDay}
              {c.status === 'closed' ? ' · closed' : ''}
            </div>
          </div>
          <div className="settings-label">${c.costUsd.toFixed(2)}</div>
        </div>
      ))}
    </section>
  )
}
