import { describe, expect, it, vi } from 'vitest';
import { createOrcaProviderLink } from './orca-provider.ts';
import type { Provider } from './types.ts';

const binding = { projectId: 'board-project', automationId: 'orca-diagnosis' };

describe('看板与 Orca 代理联动', () => {
  it.each([
    { name: '未关联的项目保持独立', project: 'another-project', next: 'custom', save: true },
    { name: '代理未变更无需同步', project: binding.projectId, next: 'claude', save: true },
    { name: '关联项目不能选择自定义代理', project: binding.projectId, next: 'custom', save: false },
  ] as const)('$name', async ({ project, next, save: shouldSave }) => {
    const edit = vi.fn(async () => {});
    const save = vi.fn(() => next);
    const change = createOrcaProviderLink(binding, edit).update(project, 'claude', next, save);
    if (shouldSave) await expect(change).resolves.toBe(next);
    else await expect(change).rejects.toThrow('仅支持');
    expect(edit).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(shouldSave ? 1 : 0);
  });

  it.each(['claude', 'codex', 'custom'] as const)('反向读取 Orca 的 %s', async (remote) => {
    const current = remote === 'claude' ? 'codex' : 'claude';
    const read = vi.fn(async () => remote);
    const edit = vi.fn(async () => {});
    const save = vi.fn();
    const link = createOrcaProviderLink(binding, edit, read);
    const change = link.refresh(binding.projectId, () => current, save);
    if (remote === 'custom') await expect(change).rejects.toThrow('仅支持');
    else await change;
    expect(save.mock.calls).toEqual(remote === 'custom' ? [] : [[remote]]);
    expect(edit).not.toHaveBeenCalled();
    await link.refresh('unlinked', () => current, save);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('并发读取合并，较早的 Orca 快照不会覆盖看板刚完成的切换', async () => {
    let completeRead!: (value: string) => void;
    const read = vi.fn(async () => 'codex').mockImplementationOnce(() => new Promise((resolve) => { completeRead = resolve; }));
    const edit = vi.fn(async () => {});
    const link = createOrcaProviderLink(binding, edit, read);
    let selected: Provider = 'claude';
    const save = vi.fn();
    const first = link.refresh(binding.projectId, () => selected, save);
    const second = link.refresh(binding.projectId, () => selected, save);
    expect(first).toBe(second);
    await link.update(binding.projectId, selected, 'codex', () => { selected = 'codex'; });
    completeRead('claude');
    await first;
    expect(read).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
  });

  it('Orca 切换失败时不保存看板切换，随后可以重试', async () => {
    const edit = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Orca 不可用'));
    const link = createOrcaProviderLink(binding, edit);
    const save = vi.fn(() => 'codex');
    await expect(link.update(binding.projectId, 'claude', 'codex', save)).rejects.toThrow('Orca 不可用');
    expect(save).not.toHaveBeenCalled();
    await expect(link.update(binding.projectId, 'claude', 'codex', save)).resolves.toBe('codex');
  });

  it('看板保存失败时尝试恢复 Orca 原代理', async () => {
    const edit = vi.fn(async () => {});
    const link = createOrcaProviderLink(binding, edit);
    await expect(link.update(binding.projectId, 'claude', 'codex', () => {
      throw new Error('看板保存失败');
    })).rejects.toThrow('看板保存失败');
    expect(edit.mock.calls).toEqual([[binding.automationId, 'codex'], [binding.automationId, 'claude']]);
  });

  it('联动进行时拒绝并发的代理保存', async () => {
    let finish!: () => void;
    const edit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const link = createOrcaProviderLink(binding, edit);
    const first = link.update(binding.projectId, 'claude', 'codex', () => 'codex');
    const stale = vi.fn();
    await expect(link.update(binding.projectId, 'claude', 'claude', stale)).rejects.toThrow('正在切换');
    expect(stale).not.toHaveBeenCalled();
    finish();
    await expect(first).resolves.toBe('codex');
  });

  it.each([
    ['claude', 'codex'],
    ['codex', 'claude'],
  ] as const)('从 %s 切换到 %s，先验证 Orca 再保存项目', async (current, next) => {
    const actions: string[] = [];
    const edit = vi.fn(async (_id: string, provider: Provider) => { actions.push(`orca:${provider}`); });
    const link = createOrcaProviderLink(binding, edit);
    const result = await link.update(binding.projectId, current, next, () => {
      actions.push(`board:${next}`);
      return next;
    });
    expect(result).toBe(next);
    expect(edit).toHaveBeenCalledWith(binding.automationId, next);
    expect(actions).toEqual([`orca:${next}`, `board:${next}`]);
  });
});
