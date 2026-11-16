import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_EXPORT_PRESETS } from '../../shared/export-presets'
import { loadExportPresets } from './presets'

const file = () => join(mkdtempSync(join(tmpdir(), 'elynt-presets-')), 'export-presets.json')

describe('loading export presets', () => {
  it('uses the presets that ship with the app when the owner has no file of their own', () => {
    expect(loadExportPresets(file())).toEqual(DEFAULT_EXPORT_PRESETS)
  })

  it("reads the owner's file, so a platform's new limits need no rebuild", () => {
    const path = file()
    const edited = structuredClone(DEFAULT_EXPORT_PRESETS)
    edited.presets.vertical.maxSeconds = 180
    writeFileSync(path, JSON.stringify(edited))
    expect(loadExportPresets(path).presets.vertical.maxSeconds).toBe(180)
  })

  it('falls back to the shipped presets, and says why, when the file is broken', () => {
    const path = file()
    const broken = structuredClone(DEFAULT_EXPORT_PRESETS) as unknown as { presets: { canvas: { fps: number } } }
    broken.presets.canvas.fps = -1
    writeFileSync(path, JSON.stringify(broken))
    const warn = vi.fn()
    expect(loadExportPresets(path, warn)).toEqual(DEFAULT_EXPORT_PRESETS)
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/canvas.*fps/))
  })
})
