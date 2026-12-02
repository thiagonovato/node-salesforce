import type pg from 'pg';
import { claimPending, isOnDnc, markFailed, markRetry, markSynced } from '../leads/repository.js';
import {
  SalesforceError,
  toSalesforceLeadInput,
  type SalesforceGateway,
} from '../salesforce/gateway.js';
import { computeBackoffMs } from './backoff.js';

export interface WorkerDeps {
  pool: pg.Pool;
  gateway: SalesforceGateway;
  maxAttempts: number;
  batchSize?: number;
  leaseSeconds?: number;
  now?: () => Date;
  random?: () => number;
  log: { info(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

export interface BatchResult {
  synced: number;
  retried: number;
  failed: number;
}

export async function processBatch(deps: WorkerDeps): Promise<BatchResult> {
  const { pool, gateway, maxAttempts, log } = deps;
  const now = deps.now ?? (() => new Date());
  const leads = await claimPending(pool, deps.batchSize ?? 10, deps.leaseSeconds ?? 60);
  const result: BatchResult = { synced: 0, retried: 0, failed: 0 };

  for (const lead of leads) {
    try {
      // The number may have joined the DNC list while the lead waited in the outbox.
      if (await isOnDnc(pool, lead.phoneE164)) {
        if (await markFailed(pool, lead.id, lead.attempts, 'ON_DNC')) result.failed++;
        log.info({ leadId: lead.id }, 'sync.lead_dnc');
        continue;
      }
      const { salesforceId, ownerId, needsReview } = await gateway.upsertLead(toSalesforceLeadInput(lead));
      if (await markSynced(pool, lead.id, lead.attempts, salesforceId, { ownerId, needsReview })) result.synced++;
      else log.info({ leadId: lead.id }, 'sync.stale_claim');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const retryable = err instanceof SalesforceError ? err.retryable : true;
      let written: boolean;
      if (retryable && lead.attempts < maxAttempts) {
        const delay = computeBackoffMs(lead.attempts, deps.random);
        written = await markRetry(pool, lead.id, lead.attempts, message, new Date(now().getTime() + delay));
        if (written) result.retried++;
      } else {
        written = await markFailed(pool, lead.id, lead.attempts, message);
        if (written) result.failed++;
      }
      log.error({ leadId: lead.id, attempts: lead.attempts, retryable, stale: !written }, 'sync.lead_error');
    }
  }
  return result;
}

export function startWorker(deps: WorkerDeps, intervalMs: number): { stop(): Promise<void> } {
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;

  const tick = () => {
    inFlight = processBatch(deps)
      .then(() => undefined)
      .catch((err: unknown) => {
        deps.log.error({ err: err instanceof Error ? err.message : String(err) }, 'sync.batch_error');
      })
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, intervalMs);
      });
  };
  timer = setTimeout(tick, 0);

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await inFlight;
    },
  };
}
