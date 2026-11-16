import { existsSync, readFileSync } from 'node:fs'
import { DEFAULT_EXPORT_PRESETS, parseExportPresets, type ExportPresets } from '../../shared/export-presets'

/**
 * The export presets the queue plans with (V17). An owner's export-presets.json beside the
 * database replaces the shipped ones when a platform changes its limits, with no rebuild.
 * A broken file is reported and the shipped presets are used.
 */
export function loadExportPresets(file: string, warn: (message: string) => void = console.warn): ExportPresets {
  if (!existsSync(file)) return DEFAULT_EXPORT_PRESETS
  try {
    return parseExportPresets(JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    warn(`Ignoring ${file}: ${e instanceof Error ? e.message : String(e)}`)
    return DEFAULT_EXPORT_PRESETS
  }
}
