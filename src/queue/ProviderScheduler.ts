import { GatewayError } from '../api/errors.js';
import type { Provider, ProviderRequest, ProviderResponse } from '../providers/Provider.js';

type QueueItem = {
  request: ProviderRequest;
  resolve: (value: ProviderResponse) => void;
  reject: (reason: unknown) => void;
};

export type ProviderStats = {
  running: number;
  queued: number;
  completed: number;
  failed: number;
  rejected: number;
  maxConcurrency: number;
  mode: string;
};

export class ProviderScheduler {
  private queues = new Map<string, QueueItem[]>();
  private running = new Map<string, number>();
  private completed = new Map<string, number>();
  private failed = new Map<string, number>();
  private rejected = new Map<string, number>();

  constructor(
    private providers: Map<string, Provider>,
    private globalMaxQueueSize: number,
  ) {}

  async execute(providerName: string, request: ProviderRequest): Promise<ProviderResponse> {
    const provider = this.providers.get(providerName);
    if (!provider) {
      throw new GatewayError('PROVIDER_UNAVAILABLE', `Unknown provider '${providerName}'`, 400);
    }

    const totalQueued = [...this.queues.values()].reduce((sum, queue) => sum + queue.length, 0);
    if (totalQueued >= this.globalMaxQueueSize) {
      this.bump(this.rejected, providerName);
      throw new GatewayError('QUEUE_FULL', 'Gateway queue is full', 503);
    }

    return new Promise((resolve, reject) => {
      const queue = this.queues.get(providerName) || [];
      queue.push({ request, resolve, reject });
      this.queues.set(providerName, queue);
      this.pump(providerName);
    });
  }

  stats(): Record<string, ProviderStats> {
    const out: Record<string, ProviderStats> = {};
    for (const [name, provider] of this.providers) {
      out[name] = {
        running: this.running.get(name) || 0,
        queued: this.queues.get(name)?.length || 0,
        completed: this.completed.get(name) || 0,
        failed: this.failed.get(name) || 0,
        rejected: this.rejected.get(name) || 0,
        maxConcurrency: provider.maxConcurrency,
        mode: provider.mode,
      };
    }
    return out;
  }

  private pump(providerName: string): void {
    const provider = this.providers.get(providerName);
    if (!provider) return;

    const running = this.running.get(providerName) || 0;
    if (running >= provider.maxConcurrency) return;

    const queue = this.queues.get(providerName) || [];
    const item = queue.shift();
    if (!item) return;

    this.queues.set(providerName, queue);
    this.running.set(providerName, running + 1);

    provider.complete(item.request)
      .then(result => {
        this.bump(this.completed, providerName);
        item.resolve(result);
      })
      .catch(err => {
        this.bump(this.failed, providerName);
        item.reject(err);
      })
      .finally(() => {
        this.running.set(providerName, Math.max(0, (this.running.get(providerName) || 1) - 1));
        this.pump(providerName);
      });

    this.pump(providerName);
  }

  private bump(map: Map<string, number>, providerName: string): void {
    map.set(providerName, (map.get(providerName) || 0) + 1);
  }
}
