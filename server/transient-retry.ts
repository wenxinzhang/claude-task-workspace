import type { Task } from './types.ts';

/**
 * 网关 / 网络的临时故障：不是任务本身的问题，过一阵再试往往就好。
 * 只认连接中断、超时、上游不可用这几类；403（内容被拦截、额度不足）、401 等不算，重试也不会好。
 */
const TRANSIENT = [
  /Connection lost/i,
  /connection (reset|refused|closed|error)/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i,
  /fetch failed|network error|request timed out/i,
  /\b(502|503|504|529)\b/,
  /overloaded|No available channel|Service Unavailable|Bad Gateway|Gateway Time-?out/i,
];

export function isTransientError(text: string | undefined): boolean {
  if (!text) return false;
  return TRANSIENT.some((re) => re.test(text));
}

/** 用户定的节奏：断了之后 30 分钟、再 1 小时、再 2 小时各试一次，三次都不行就先放着 */
export const RETRY_DELAYS_MS = [30 * 60_000, 60 * 60_000, 120 * 60_000];

export type TransientRetry = NonNullable<Task['transientRetry']>;

/**
 * 一次临时故障之后的重试安排。prev 是这次失败之前的记录（没有表示第一次失败）。
 * 已经重试满三次时返回 exhausted，不再安排。
 */
export function planRetry(prev: Task['transientRetry'], error: string, now: number, extra: Partial<TransientRetry> = {}): TransientRetry {
  const retries = prev?.retries ?? 0;
  const delay = RETRY_DELAYS_MS[retries];
  if (delay === undefined) return { ...prev, ...extra, retries, error, nextAt: undefined, exhausted: true };
  return { ...prev, ...extra, retries, error, nextAt: now + delay, exhausted: undefined };
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });

/** 写在任务错误信息后面，看板卡片上直接看得到 */
export function retryNote(r: TransientRetry): string {
  if (r.exhausted) return `（网关临时故障，已按 30 分钟 / 1 小时 / 2 小时重试 ${RETRY_DELAYS_MS.length} 次仍未恢复，先放着，需要时手动重试）`;
  return `（网关临时故障，将在 ${hhmm(r.nextAt!)} 自动重试，第 ${r.retries + 1}/${RETRY_DELAYS_MS.length} 次）`;
}
