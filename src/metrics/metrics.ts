import type { ProviderStats } from '../queue/ProviderScheduler.js';

export type GlobalStats = {
  running: number;
  queued: number;
  completed: number;
  failed: number;
  rejected: number;
};

export function aggregateGlobal(providerStats: Record<string, ProviderStats>): GlobalStats {
  const totals: GlobalStats = { running: 0, queued: 0, completed: 0, failed: 0, rejected: 0 };
  for (const stats of Object.values(providerStats)) {
    totals.running += stats.running;
    totals.queued += stats.queued;
    totals.completed += stats.completed;
    totals.failed += stats.failed;
    totals.rejected += stats.rejected;
  }
  return totals;
}
