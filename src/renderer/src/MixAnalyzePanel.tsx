import { useEffect, useState } from 'react'
import type { CheckedFine, Finding, MeasuredValue, MixRun } from '../../shared/mix-analysis'
import type { MixProject } from '../../shared/mix-project'
import { findingsInSpace } from '../../shared/space-map'
import { SpaceMapGrid } from './SpaceMapGrid'
import { MixAbPlayer } from './MixAbPlayer'

function errorText(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
}

const CONFIDENCE: Record<Finding['confidence'], string> = {
  measured: 'Measured',
  guess: 'Best guess',
  setting: 'From settings'
}

function number(value: number): string {
  return value.toFixed(1).replace('-', '−')
}

function measuredText(m: MeasuredValue): string {
  return `${m.label}: ${number(m.value)} ${m.unit}`
}

/**
 * Analyze (M4): one button that measures the newest mixdown and runs the checks, then a plain list of
 * findings and what was checked and fine: headroom, and the Live Set settings checks (M7).
 */
export function MixAnalyzePanel({ project }: { project: MixProject }) {
  const [run, setRun] = useState<MixRun | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [space, setSpace] = useState<string | null>(null)

  useEffect(() => {
    setRun(null)
    setSpace(null)
    void window.elynt.mixAnalysis.latest(project.trackId).then(setRun, () => {})
  }, [project.trackId])

  const analyze = async () => {
    setBusy(true)
    setError(null)
    try {
      setRun(await window.elynt.mixAnalysis.run(project.trackId))
      setSpace(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const result = run?.result
  const shown = result ? findingsInSpace(result.findings, space) : []
  return (
    <section className="live-set mix-project mix-analyze">
      <div className="live-set-head">
        <h2>Analyze</h2>
        <button type="button" disabled={busy || !project.readyToAnalyze} onClick={() => void analyze()}>
          {busy ? 'Measuring…' : run ? 'Analyze again' : 'Analyze'}
        </button>
      </div>
      {!project.readyToAnalyze && <p className="hint">Analyze needs a Live Set and at least a mixdown in the bounce folder.</p>}
      {error && <p className="error">{error}</p>}
      {result && run && (
        <>
          <p className="hint">
            {result.mixdown.file} · {new Date(run.ranAt).toLocaleString()} · measured in {result.seconds.toFixed(1)} s ·{' '}
            {number(result.mixdown.integratedLufs)} LUFS, peaks {number(result.mixdown.truePeakDbtp)} dBTP
          </p>
          {result.spaceMap ? (
            <>
              <h3>Space map</h3>
              <SpaceMapGrid map={result.spaceMap} findings={result.findings} picked={space} onPick={setSpace} />
            </>
          ) : (
            <p className="hint">This run is from before the space map. Analyze again to see it.</p>
          )}
          <h3>
            Findings{space && <> in {space.replace(/-(mid|side)$/, ' $1')}</>}
            {space && (
              <button type="button" className="link" onClick={() => setSpace(null)}>
                Show all
              </button>
            )}
          </h3>
          {shown.length === 0 ? (
            <p className="hint">{space ? 'No findings in this space yet.' : 'Nothing to fix from the checks so far.'}</p>
          ) : (
            <ul className="findings">
              {shown.map((f) => (
                <FindingItem key={f.id} finding={f} />
              ))}
            </ul>
          )}
          <h3>Checked and fine</h3>
          {result.fine.length === 0 ? (
            <p className="hint">Nothing yet.</p>
          ) : (
            <ul className="findings fine">
              {result.fine.map((f) => (
                <FineItem key={f.id} fine={f} />
              ))}
            </ul>
          )}
        </>
      )}
      <MixAbPlayer trackId={project.trackId} runId={run?.id ?? null} />
    </section>
  )
}

function settingText(v: MeasuredValue): string {
  return `${v.label} ${Number.isInteger(v.value) ? v.value : number(v.value)}${v.unit ? ` ${v.unit}` : ''}`
}

function FindingItem({ finding }: { finding: Finding }) {
  const parts = [finding.step, finding.where]
  if (finding.measured) parts.push(measuredText(finding.measured))
  if (finding.measured && finding.target) {
    parts.push(`target ${number(finding.target.min)} to ${number(finding.target.max)} ${finding.measured.unit}`)
  }
  if (finding.values?.length) parts.push(finding.values.map(settingText).join(', '))
  return (
    <li>
      <strong>{finding.title}</strong> <span className="confidence">{CONFIDENCE[finding.confidence]}</span>
      <div className="hint">{parts.join(' · ')}</div>
      <div>{finding.detail}</div>
    </li>
  )
}

function FineItem({ fine }: { fine: CheckedFine }) {
  return (
    <li>
      <strong>{fine.title}</strong>
      <div className="hint">{fine.detail}</div>
    </li>
  )
}
