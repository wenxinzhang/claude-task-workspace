import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createEvoDispatch, SOFTWARE } from './galaxy-evo.ts';
import { Store } from './store.ts';

it('显式领取一条原请求，网络重试复用任务 ID，回报使用实际测试和门禁证据', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-board-test-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(path.join(root, 'workdir'));
  const workdir = fs.realpathSync.native(path.join(root, 'workdir'));
  const store = new Store(data);
  const project = store.createProject({ name: '隔离试验', workdir, exec: { autoStart: false, autoCommit: false } });
  const id = 'evo-20261205-04e6b667';
  const window = vi.fn().mockRejectedValueOnce(new Error('连接超时')).mockResolvedValue({
    id, status: 'delegated', attempts: 1, feedback: '试验反馈',
  });
  try {
    const bridge = createEvoDispatch(store, { projectId: project.id, workdir }, window);
    const wrongProject = createEvoDispatch(store, { projectId: project.id, workdir: root }, window);
    await expect(wrongProject.claim(id)).rejects.toThrow(/工作目录/);
    await expect(bridge.claim('all')).rejects.toThrow(/ID/);
    expect(window).not.toHaveBeenCalled();
    await expect(bridge.claim(id)).rejects.toThrow(/连接超时/);
    expect(store.list()).toHaveLength(1);
    const first = window.mock.calls[0][0];
    const claimed = await bridge.claim(id);
    expect(first).toEqual({ operation: 'evo-claim', software: SOFTWARE, id, external_key: claimed.taskId });
    expect(window.mock.calls[1][0]).toEqual(first);
    expect((await bridge.claim(id)).taskId).toBe(claimed.taskId);
    expect(store.get(claimed.taskId)).toMatchObject({ status: 'pending_confirm', description: '试验反馈' });
    store.setStatus(claimed.taskId, 'blocked', { error: '测试确实失败', gate: {
      verdict: 'fail', reasons: [], items: [], changedFiles: ['server/a.ts'], outOfScope: [], testCommand: { exitCode: 2 }, at: 1,
    } });
    window.mockRejectedValueOnce(new Error('回报超时'));
    bridge.record(claimed.taskId);
    await expect(bridge.retry(id)).rejects.toThrow(/回报超时/);
    const failed = window.mock.calls.at(-1)?.[0];
    expect(failed).toMatchObject({ operation: 'evo-report', outcome: 'failed', tests: { exit_code: 2 }, gate: 'fail', merged: false });
    const reopened = new Store(data);
    const retry = createEvoDispatch(reopened, { projectId: project.id, workdir }, window);
    await retry.retry(id);
    expect(window.mock.calls.at(-1)?.[0]).toEqual(failed);
    const count = window.mock.calls.length;
    await retry.retry(id);
    expect(window).toHaveBeenCalledTimes(count);
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 350));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
