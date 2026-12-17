import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ORCA_ACK_TIMEOUT_MS, ORCA_MAX_IN_FLIGHT, ORCA_MAX_SENDS, ObservationStore } from './observe.ts';
import { observerWebhook, takeObserverWebhook, wireOrcaObserver } from './observe-notify.ts';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('未显式接线的观察者不读取继承的常驻 webhook', () => {
  vi.stubEnv('ABU_ORCA_OBSERVER_WEBHOOK', 'https://example.invalid/observer');
  try {
    expect(observerWebhook()).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

it('服务入口接线后不再把凭据传给子进程', () => {
  const env = { ABU_ORCA_OBSERVER_WEBHOOK: 'https://example.invalid/observer', PORT: '5174' };
  expect(takeObserverWebhook(env)?.href).toBe('https://example.invalid/observer');
  expect(env).toEqual({ PORT: '5174' });
  expect(takeObserverWebhook(env)).toBeUndefined();
});

it('只发送去重后的工具观察编号，失败保留重试，成功后重启不会再发', async () => {
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-orca-observation-'));
  const url = observerWebhook('http://127.0.0.1/hook');
  const reply = (ok: boolean) => ({ ok, body: null });
  const send = vi.fn().mockResolvedValueOnce(reply(false)).mockResolvedValue(reply(true));
  vi.stubGlobal('fetch', send);
  const records = new ObservationStore(dir);
  const input = { projectId: '', kind: 'exec_error', severity: 'error', title: '标题', detail: '仅本地原始资料', context: {}, source: 'code', key: 'same' } as const;
  let dispose = wireOrcaObserver(records, url, () => true);
  try {
    const first = records.add(input);
    records.add(input);
    records.add({ ...input, key: 'project', attribution: 'project' });
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ source: 'auto_bug_upload', action: 'observation.new', observationId: first.id });
    expect(records.pendingOrcaNotifications()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(2);
    records.flush();
    dispose();
    const restarted = new ObservationStore(dir);
    dispose = wireOrcaObserver(restarted, url, () => true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(restarted.pendingOrcaNotifications()).toEqual([]);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const toolInput = (key: string) =>
  ({ projectId: '', kind: 'exec_error', severity: 'error', title: '标题', detail: '', context: {}, source: 'code', key }) as const;

function withStore(fn: (records: ObservationStore) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-orca-ack-'));
  try {
    fn(new ObservationStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

it('推送成功但没回执按指数退避重发，推满上限停发且留在台账', () => withStore((records) => {
  const t0 = 1_000_000;
  const o = records.add(toolInput('a'), t0);
  let now = t0;
  for (let i = 0; i < ORCA_MAX_SENDS; i++) {
    const [due] = records.pendingOrcaNotifications(now);
    expect(due?.id).toBe(o.id);
    records.markOrcaSent(o.id, due.orcaNotifyAt!, now);
    const wait = ORCA_ACK_TIMEOUT_MS * 2 ** i;
    expect(records.pendingOrcaNotifications(now + wait - 1)).toEqual([]);
    now += wait;
  }
  expect(records.pendingOrcaNotifications(now + 365 * 86_400_000)).toEqual([]);
  expect(records.get(o.id)).toMatchObject({ status: 'new', orcaNotifyAt: t0, orcaSends: ORCA_MAX_SENDS });
}));

it('同时等回执的记录有上限，到期重发时从没推出去的排在前面', () => withStore((records) => {
  const t0 = 1_000_000;
  const added = ['a', 'b', 'c'].map((key) => records.add(toolInput(key), t0));
  const first = records.pendingOrcaNotifications(t0);
  expect(first).toHaveLength(ORCA_MAX_IN_FLIGHT);
  for (const r of first) records.markOrcaSent(r.id, r.orcaNotifyAt!, t0);
  expect(records.pendingOrcaNotifications(t0 + 1)).toEqual([]);
  const later = records.pendingOrcaNotifications(t0 + ORCA_ACK_TIMEOUT_MS);
  expect(later).toHaveLength(ORCA_MAX_IN_FLIGHT);
  expect(later[0].id).toBe(added[2].id);
}));

it('回执后不再重发，复发时推送次数和回执从头算', () => withStore((records) => {
  const t0 = 1_000_000;
  const o = records.add(toolInput('a'), t0);
  records.markOrcaSent(o.id, t0, t0);
  records.ackOrca(o.id, t0 + 1);
  expect(records.pendingOrcaNotifications(t0 + 100 * ORCA_ACK_TIMEOUT_MS)).toEqual([]);
  const acked = records.get(o.id);
  expect(acked?.orcaAckAt).toBe(t0 + 1);
  expect(acked && 'orcaNotifyAt' in acked).toBe(false);
  records.setStatus(o.id, 'reviewing', t0 + 2);
  const back = t0 + 2 + 25 * 3_600_000;
  const recurred = records.add(toolInput('a'), back);
  expect(recurred.id).toBe(o.id);
  expect(recurred).toMatchObject({ status: 'new', orcaNotifyAt: back });
  for (const field of ['orcaSends', 'orcaSentAt', 'orcaAckAt']) expect(field in recurred).toBe(false);
  expect(records.pendingOrcaNotifications(back).map((r) => r.id)).toEqual([o.id]);
}));
