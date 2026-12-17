import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Store } from './store.ts';

// 收件箱甄别删除：只删本地，飞书不动；删掉的飞书记录以后同步都跳过
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exclude-test-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const feishuTask = (store: Store, projectId: string, recordId: string, title: string) =>
  store.create({ projectId, title, description: '', source: 'feishu', sourceId: recordId });

it('删除飞书任务后记住这条记录：按记录 ID 或标题都算已排除', () => {
  const store = new Store(dir);
  const t = feishuTask(store, 'p1', 'rec1', '  按钮点不动 ');
  store.removeAndExclude(t.id);
  expect(store.get(t.id)).toBeUndefined();
  expect(store.isExcluded('p1', 'rec1', '别的标题')).toBe(true);
  // 副本表格的 record_id 会变：与导入去重一致，标题相同也算同一条
  expect(store.isExcluded('p1', 'recX', '按钮点不动')).toBe(true);
  expect(store.isExcluded('p1', 'rec2', '另一条')).toBe(false);
  // 只在本项目内排除
  expect(store.isExcluded('p2', 'rec1', '按钮点不动')).toBe(false);
});

it('手动创建的任务删除后不记排除', () => {
  const store = new Store(dir);
  const t = store.create({ projectId: 'p1', title: '手写的', description: '', source: 'manual' });
  store.removeAndExclude(t.id);
  expect(store.get(t.id)).toBeUndefined();
  expect(store.isExcluded('p1', '', '手写的')).toBe(false);
});

it('排除记录写盘，重启后仍然有效；删除项目时一并清掉', () => {
  const store = new Store(dir);
  store.removeAndExclude(feishuTask(store, 'p1', 'rec1', 'a').id);
  store.removeAndExclude(feishuTask(store, 'p2', 'rec2', 'b').id);
  const reopened = new Store(dir);
  expect(reopened.isExcluded('p1', 'rec1', '')).toBe(true);
  reopened.removeProject('p1');
  expect(new Store(dir).isExcluded('p1', 'rec1', '')).toBe(false);
  expect(new Store(dir).isExcluded('p2', 'rec2', '')).toBe(true);
});

it('没有记录 ID 的飞书任务删除后按标题排除', () => {
  const store = new Store(dir);
  const t = store.create({ projectId: 'p1', title: '旧数据', description: '', source: 'feishu' });
  store.removeAndExclude(t.id);
  expect(store.isExcluded('p1', 'recNew', '旧数据')).toBe(true);
});

it('排除名单文件被改坏时不抛错，当作没有排除', () => {
  fs.writeFileSync(path.join(dir, 'excluded.json'), JSON.stringify({ p1: 'x', p2: [null, { recordId: 'rec2', title: 'b' }] }), 'utf8');
  const store = new Store(dir);
  expect(store.isExcluded('p1', 'rec1', 'a')).toBe(false);
  expect(store.isExcluded('p2', 'rec2', '')).toBe(true);
});

it('排除名单文件不是合法 JSON 时不抛错，当作没有排除', () => {
  fs.writeFileSync(path.join(dir, 'excluded.json'), '{ 这不是 JSON', 'utf8');
  const store = new Store(dir);
  expect(store.isExcluded('p1', 'rec1', 'a')).toBe(false);
});

it('同名但记录 ID 不同的也记下：之后飞书改了标题仍按记录 ID 排除', () => {
  const store = new Store(dir);
  store.removeAndExclude(feishuTask(store, 'p1', 'rec1', '同名').id);
  store.removeAndExclude(feishuTask(store, 'p1', 'rec2', '同名').id);
  expect(store.isExcluded('p1', 'rec2', '飞书上改过的标题')).toBe(true);
});

it('同一条记录删两次只记一条', () => {
  const store = new Store(dir);
  store.removeAndExclude(feishuTask(store, 'p1', 'rec1', 'a').id);
  store.removeAndExclude(feishuTask(store, 'p1', 'rec1', 'a').id);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'excluded.json'), 'utf8'));
  expect(raw.p1).toHaveLength(1);
});