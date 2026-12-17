import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Store } from './store.ts';
import type { Task } from './types.ts';

// 修复日历按 doneAt 归日：进入「已通过」时记一次，之后其他字段更新不改它
let dir: string;
beforeEach(() => {
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'done-at-test-'));
});
afterEach(() => {
  // 防抖写盘的定时器随假时钟一起丢弃，不会在目录删掉后再写
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

const newTask = (store: Store) => store.create({ projectId: 'p1', title: 't', description: '', source: 'manual' });

it('进入已通过时记 doneAt，之后更新其他字段、重复设为已通过都不改它', () => {
  const store = new Store(dir);
  const t = newTask(store);
  vi.setSystemTime(1000);
  store.setStatus(t.id, 'done');
  expect(store.get(t.id)?.doneAt).toBe(1000);

  vi.setSystemTime(5000);
  store.update(t.id, { summary: '后来补的说明' });
  store.setStatus(t.id, 'done', { manualChecks: undefined });
  expect(store.get(t.id)?.doneAt).toBe(1000);
  expect(store.get(t.id)?.updatedAt).toBe(5000);
});

it('离开已通过时清掉 doneAt，重新通过时按新的时刻记', () => {
  const store = new Store(dir);
  const t = newTask(store);
  vi.setSystemTime(1000);
  store.setStatus(t.id, 'done');
  vi.setSystemTime(2000);
  store.setStatus(t.id, 'pending_confirm');
  expect(store.get(t.id)?.doneAt).toBeUndefined();
  vi.setSystemTime(3000);
  store.setStatus(t.id, 'done');
  expect(store.get(t.id)?.doneAt).toBe(3000);
});

it('直接用 update 改状态也维护 doneAt：不靠调用方记得走 setStatus', () => {
  const store = new Store(dir);
  const t = newTask(store);
  vi.setSystemTime(1000);
  store.update(t.id, { status: 'done' });
  expect(store.get(t.id)?.doneAt).toBe(1000);
  vi.setSystemTime(2000);
  store.update(t.id, { status: 'done', summary: 'x' });
  expect(store.get(t.id)?.doneAt).toBe(1000);
  store.update(t.id, { status: 'todo' });
  expect(store.get(t.id)?.doneAt).toBeUndefined();
  // 不带 status 的 patch 不能顺手改 doneAt
  vi.setSystemTime(3000);
  store.setStatus(t.id, 'done');
  store.update(t.id, { doneAt: 1 });
  expect(store.get(t.id)?.doneAt).toBe(3000);
});

it('写盘再重载后 doneAt 保持不变，清掉的 doneAt 不会留在文件里', () => {
  const store = new Store(dir);
  const a = newTask(store);
  const b = newTask(store);
  vi.setSystemTime(1000);
  store.setStatus(a.id, 'done');
  store.setStatus(b.id, 'done');
  store.setStatus(b.id, 'review');
  store.flush();
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8')) as Task[];
  expect(raw.find((t) => t.id === b.id)).not.toHaveProperty('doneAt');
  vi.setSystemTime(9000);
  const reopened = new Store(dir);
  expect(reopened.get(a.id)?.doneAt).toBe(1000);
  expect(reopened.get(b.id)?.doneAt).toBeUndefined();
});

it('直接以已通过状态创建的任务也记 doneAt', () => {
  vi.setSystemTime(4000);
  const store = new Store(dir);
  const t = store.create({ projectId: 'p1', title: 't', description: '', source: 'manual', status: 'done' });
  expect(t.doneAt).toBe(4000);
});

it('旧数据加载时补 doneAt：门禁时间 → 飞书回写时间 → 最后更新时间，人工处理完成的跳过门禁时间', () => {
  const base = { projectId: 'p1', title: 't', description: '', analysis: '', analyzing: false, source: 'feishu', order: 0, logs: [], createdAt: 1 };
  const old = [
    { ...base, id: 'gate', status: 'done', gate: { at: 10 }, writeback: { at: 20 }, updatedAt: 30 },
    { ...base, id: 'manual', status: 'done', resolvedManually: true, gate: { at: 10 }, writeback: { at: 20 }, updatedAt: 30 },
    { ...base, id: 'bare', status: 'done', updatedAt: 30 },
    { ...base, id: 'kept', status: 'done', doneAt: 5, gate: { at: 10 }, updatedAt: 30 },
    { ...base, id: 'todo', status: 'todo', gate: { at: 10 }, updatedAt: 30 },
  ];
  fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify(old));
  const store = new Store(dir);
  const doneAt = (id: string) => store.get(id)?.doneAt;
  expect(doneAt('gate')).toBe(10);
  expect(doneAt('manual')).toBe(20);
  expect(doneAt('bare')).toBe(30);
  expect(doneAt('kept')).toBe(5);
  expect(doneAt('todo')).toBeUndefined();
  // 补完之后再改别的字段，完成时间不随 updatedAt 漂移
  vi.setSystemTime(99_000);
  store.update('bare', { summary: 'x' });
  expect(doneAt('bare')).toBe(30);
});