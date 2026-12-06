import type { ReleaseCost } from '../shared/release'
import type { UsageLog } from './claude'
import type { ReleaseStore } from './releases'

/** The running API cost of every release, newest first, from the calls logged against it in `api_usage`. */
export function releaseCosts({ releases, usage }: { releases: Pick<ReleaseStore, 'list'>; usage: Pick<UsageLog, 'totalCostUsd'> }): ReleaseCost[] {
  return releases.list().map((r) => ({
    releaseId: r.id,
    trackTitle: r.trackTitle,
    releaseDay: r.releaseDay,
    status: r.status,
    costUsd: usage.totalCostUsd({ releaseId: r.id })
  }))
}
