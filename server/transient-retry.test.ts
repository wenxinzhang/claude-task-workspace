import { describe, expect, it } from 'vitest';
import { isTransientError, planRetry, RETRY_DELAYS_MS, retryNote } from './transient-retry.ts';

describe('网关临时故障识别', () => {
  it('连接中断、5xx、无可用渠道算临时故障', () => {
    expect(isTransientError('API Error: Connection lost before a response was produced. Try again.')).toBe(true);
    expect(isTransientError('API Error: 503 No available channel for model')).toBe(true);
    expect(isTransientError('request to https://x failed, reason: socket hang up')).toBe(true);
    expect(isTransientError('fetch failed')).toBe(true);
    expect(isTransientError('API Error: 529 overloaded')).toBe(true);
  });

  it('内容被拦截、额度不足、代码问题不算', () => {
    expect(isTransientError('API Error: 403 请求包含不被允许的内容（破限 / 越狱 / 破解等），已被拦截')).toBe(false);
    expect(isTransientError('API Error: 403 订阅额度不足或未配置订阅')).toBe(false);
    expect(isTransientError('实现阶段没有产生任何代码改动')).toBe(false);
    expect(isTransientError('验收项未通过：AC2')).toBe(false);
    expect(isTransientError(undefined)).toBe(false);
  });
});

describe('重试安排：30 分钟、1 小时、2 小时，三次后放着', () => {
  const now = 1_000_000;

  it('第一次失败排在 30 分钟后', () => {
    const p = planRetry(undefined, 'Connection lost', now);
    expect(p).toMatchObject({ retries: 0, nextAt: now + 30 * 60_000 });
    expect(p.exhausted).toBeUndefined();
  });

  it('重试过 1 次、2 次后依次排在 1 小时、2 小时后', () => {
    expect(planRetry({ retries: 1, error: 'x' }, 'Connection lost', now).nextAt).toBe(now + 60 * 60_000);
    expect(planRetry({ retries: 2, error: 'x' }, 'Connection lost', now).nextAt).toBe(now + 120 * 60_000);
  });

  it('三次都用完就不再安排，标记为放着', () => {
    const p = planRetry({ retries: RETRY_DELAYS_MS.length, error: 'x' }, 'Connection lost', now);
    expect(p.exhausted).toBe(true);
    expect(p.nextAt).toBeUndefined();
    expect(retryNote(p)).toContain('先放着');
  });

  it('提示文字带下次重试的次序', () => {
    expect(retryNote(planRetry(undefined, 'x', now))).toContain('第 1/3 次');
  });
});
