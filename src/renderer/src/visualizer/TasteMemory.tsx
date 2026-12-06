import { useEffect, useState } from 'react'
import type { Series } from '../../../shared/series'
import type { TasteProfile } from '../../../shared/taste-profile'
import { ipcMessage } from './VisionFlow'

/**
 * Memory across tracks (V19), shown before visions are written: which series the track is in
 * (its visions then share the series' family look instead of avoiding earlier ones), and the
 * taste profile in plain words, where Aden can hide a learned line or write his own.
 */
export function TasteMemory({ trackId }: { trackId: number }) {
  const [series, setSeries] = useState<Series[]>([])
  const [profile, setProfile] = useState<TasteProfile | null>(null)
  const [ownWords, setOwnWords] = useState('')
  const [newName, setNewName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    Promise.all([window.elynt.series.list(), window.elynt.taste.get()])
      .then(([s, p]) => {
        if (!live) return
        setSeries(s)
        setProfile(p)
        setOwnWords(p.edits.ownWords)
      })
      .catch((e: unknown) => live && setError(ipcMessage(e)))
    return () => {
      live = false
    }
  }, [trackId])

  const run = async (step: () => Promise<unknown>) => {
    setError(null)
    try {
      await step()
      setSeries(await window.elynt.series.list())
    } catch (e) {
      setError(ipcMessage(e))
    }
  }

  const current = series.find((s) => s.trackIds.includes(trackId)) ?? null
  const choose = (value: string) => {
    if (value === 'new') return setNewName('')
    void run(() => window.elynt.series.assign(trackId, value === '' ? null : Number(value)))
  }
  const create = () =>
    void run(async () => {
      const made = await window.elynt.series.create(newName ?? '')
      await window.elynt.series.assign(trackId, made.id)
      setNewName(null)
    })

  const saveEdits = (edits: TasteProfile['edits']) =>
    void window.elynt.taste
      .edit(edits)
      .then((p) => {
        setProfile(p)
        setOwnWords(p.edits.ownWords)
      })
      .catch((e: unknown) => setError(ipcMessage(e)))
  const toggle = (key: string) => {
    if (!profile) return
    const hidden = profile.edits.hidden.includes(key) ? profile.edits.hidden.filter((k) => k !== key) : [...profile.edits.hidden, key]
    saveEdits({ ...profile.edits, hidden })
  }

  return (
    <div className="taste-memory">
      <label className="taste-series">
        <span>Series</span>
        {newName === null ? (
          <select value={current?.id ?? ''} onChange={(e) => choose(e.target.value)}>
            <option value="">Not in a series (visions avoid earlier tracks')</option>
            {series.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.trackIds.length} track{s.trackIds.length === 1 ? '' : 's'})
              </option>
            ))}
            <option value="new">New series…</option>
          </select>
        ) : (
          <span className="taste-new-series">
            <input autoFocus placeholder="Series name, like the EP's title" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button className="add" onClick={create}>
              Add
            </button>
            <button className="link" onClick={() => setNewName(null)}>
              Cancel
            </button>
          </span>
        )}
      </label>
      {current && <p className="taste-note">Visions for this track share a family look with the rest of {current.name}.</p>}

      {profile && (
        <details className="taste-profile">
          <summary>
            Your taste profile{profile.choiceCount ? ` (from ${profile.choiceCount} choice${profile.choiceCount === 1 ? '' : 's'})` : ''}
          </summary>
          {profile.learned.length === 0 ? (
            <p className="taste-note">Nothing learned yet. Picks, remixes and overrides teach it.</p>
          ) : (
            <ul className="taste-lines">
              {profile.learned.map((l) => {
                const hidden = profile.edits.hidden.includes(l.key)
                return (
                  <li key={l.key} className={hidden ? 'hidden' : undefined}>
                    <span>{l.text}</span>
                    <button className="link" onClick={() => toggle(l.key)}>
                      {hidden ? 'Use again' : 'Not me'}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <label className="vision-brief">
            <span>In your own words (these come first)</span>
            <textarea
              rows={2}
              placeholder="Anything Claude should always or never do, like “never pink”."
              value={ownWords}
              onChange={(e) => setOwnWords(e.target.value)}
            />
          </label>
          <button className="ghost" disabled={ownWords.trim() === profile.edits.ownWords} onClick={() => saveEdits({ ...profile.edits, ownWords })}>
            Save my words
          </button>
        </details>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
