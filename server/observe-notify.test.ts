import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ObservationStore } from './observe.ts';
import { observerWebhook, wireOrcaObserver } from './observe-notify.ts';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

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
