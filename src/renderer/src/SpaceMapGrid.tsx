import type { Finding } from '../../shared/mix-analysis'
import { BANDS } from '../../shared/mix-setup'
import { spaceRows, type GridCell, type SpaceCell, type SpaceMap } from '../../shared/space-map'

const BAND_NAME = Object.fromEntries(BANDS.map((b) => [b.id, b.name])) as Record<SpaceCell['band'], string>
const BAND_RANGE = Object.fromEntries(
  BANDS.map((b) => [b.id, b.lowHz === null ? `under ${hz(b.highHz!)}` : b.highHz === null ? `over ${hz(b.lowHz)}` : `${hz(b.lowHz)}–${hz(b.highHz)}`])
) as Record<SpaceCell['band'], string>

function hz(value: number): string {
  return value >= 1000 ? `${value / 1000}k` : `${value}`
}

function db(value: number): string {
  return value.toFixed(1).replace('-', '−')
}

/**
 * The space map (M5): the 5 bands x mid/side, naming the Live track that fills each space.
 * Problem spaces are highlighted; tapping one picks it (the findings list then shows only that space).
 */
export function SpaceMapGrid({
  map,
  findings,
  picked,
  onPick
}: {
  map: SpaceMap
  findings: Finding[]
  picked: string | null
  onPick: (spaceId: string | null) => void
}) {
  const rows = spaceRows(map, findings)
  const pickedCell = map.cells.find((c) => c.id === picked) ?? null
  return (
    <div className="space-map">
      <div className="space-grid" role="grid" aria-label="Space map">
        <div className="space-corner" />
        <div className="space-zone">Mid</div>
        <div className="space-zone">Side</div>
        {rows.map((row) => (
          <div className="space-row" role="row" key={row.band}>
            <div className="space-band">
              {BAND_NAME[row.band]}
              <span>{BAND_RANGE[row.band]} Hz</span>
            </div>
            <Cell grid={row.mid} picked={picked} onPick={onPick} />
            <Cell grid={row.side} picked={picked} onPick={onPick} />
          </div>
        ))}
      </div>
      {pickedCell && <CellDetail cell={pickedCell} />}
    </div>
  )
}

function Cell({ grid, picked, onPick }: { grid: GridCell; picked: string | null; onPick: (id: string | null) => void }) {
  const { cell } = grid
  const isPicked = picked === cell.id
  const classes = ['space-cell', grid.highlighted && 'problem', isPicked && 'picked'].filter(Boolean).join(' ')
  const top = cell.shares[0]
  return (
    <button
      type="button"
      role="gridcell"
      className={classes}
      aria-pressed={isPicked}
      title={`${BAND_NAME[cell.band]} ${cell.zone}${grid.highlighted ? ': has problems' : ''}`}
      onClick={() => onPick(isPicked ? null : cell.id)}
    >
      <strong>{cell.leader ?? '—'}</strong>
      {top && <span className="share">{Math.round(top.share * 100)}%</span>}
      {cell.zone === 'side' && cell.sideMinusMidDb !== null && <span className="smm">{db(cell.sideMinusMidDb)} dB vs mid</span>}
      {(cell.problems.length > 0 || grid.findings > 0) && <span className="count">{cell.problems.length + grid.findings}</span>}
    </button>
  )
}

function CellDetail({ cell }: { cell: SpaceCell }) {
  return (
    <div className="space-detail">
      <h4>
        {BAND_NAME[cell.band]} {cell.zone}
      </h4>
      {cell.shares.length > 0 ? (
        <p className="hint">
          {cell.shares
            .filter((s) => s.share >= 0.01)
            .map((s) => `${s.name} ${Math.round(s.share * 100)}%`)
            .join(' · ')}
        </p>
      ) : (
        <p className="hint">No stems in the bounce folder, so the map can't say which Live track fills this space.</p>
      )}
      {cell.zone === 'side' && cell.sideMinusMidDb !== null && cell.target && (
        <p className={cell.rough ? 'hint rough' : 'hint'}>
          Side {db(cell.sideMinusMidDb)} dB against mid
          {cell.referenceSideMinusMidDb !== null ? `; your references ${db(cell.referenceSideMinusMidDb)} dB` : ''}
          {cell.target.min > -120 ? `; aim for ${db(cell.target.min)} to ${db(cell.target.max)} dB` : `; aim for under ${db(cell.target.max)} dB`}
          {cell.rough ? ' (rough: add a reference track to compare with)' : ''}
        </p>
      )}
      {cell.problems.length > 0 && (
        <ul className="findings">
          {cell.problems.map((p) => (
            <li key={p.kind}>
              <strong>{p.title}</strong> <span className="confidence">Measured</span>
              <div>{p.detail}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
