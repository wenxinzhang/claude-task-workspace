import { describe, expect, it } from 'vitest';
import type { TaskBrief } from './api.ts';
import { dayKey, fixedAt, groupFixedByDay, monthGrid, monthSummary } from './calendar-stats.ts';

// 用本地时间构造时刻：测试结果不随运行机器的时区变化
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

const task = (over: Partial<TaskBrief> & { id: string }): TaskBrief =>
  ({
    projectId: 'p1',
    title: over.id,
    status: 'done',
    createdAt: at(2026, 12, 1),
    updatedAt: at(2026, 12, 1),
    ...over,
  }) as TaskBrief;

describe('fixedAt', () => {
  it('有 doneAt 时以它为准，不看门禁、回写和更新时间', () => {
    expect(fixedAt(task({ id: 'd', doneAt: 7, gate: { at: 1 } as TaskBrief['gate'], writeback: { at: 2 } as TaskBrief['writeback'], updatedAt: 3 }))).toBe(7);
  });

  it('优先取门禁时间，其次飞书回写时间，最后更新时间', () => {
    expect(fixedAt(task({ id: 'a', gate: { at: 1 } as TaskBrief['gate'], writeback: { at: 2 } as TaskBrief['writeback'], updatedAt: 3 }))).toBe(1);
    expect(fixedAt(task({ id: 'b', writeback: { at: 2 } as TaskBrief['writeback'], updatedAt: 3 }))).toBe(2);
    expect(fixedAt(task({ id: 'c', updatedAt: 3 }))).toBe(3);
  });

  it('人工处理完成的任务不取门禁时间：门禁可能是更早那次没通过的结论', () => {
    const t = task({ id: 'm', resolvedManually: true, gate: { at: 1 } as TaskBrief['gate'], writeback: { at: 2 } as TaskBrief['writeback'], updatedAt: 3 });
    expect(fixedAt(t)).toBe(2);
    expect(fixedAt({ ...t, writeback: undefined })).toBe(3);
  });
});

describe('dayKey', () => {
  it('按本地日期归日，23:59 与次日 00:01 分属两天', () => {
    expect(dayKey(at(2026, 12, 13, 23, 59))).toBe('2026-12-13');
    expect(dayKey(at(2026, 12, 14, 0, 1))).toBe('2026-12-14');
  });
});

describe('groupFixedByDay', () => {
  const tasks = [
    task({ id: 'late', updatedAt: at(2026, 12, 13, 18) }),
    task({ id: 'early', updatedAt: at(2026, 12, 13, 9) }),
    task({ id: 'other', projectId: 'p2', updatedAt: at(2026, 12, 13, 10) }),
    task({ id: 'todo', status: 'todo', updatedAt: at(2026, 12, 13) }),
    task({ id: 'review', status: 'review', updatedAt: at(2026, 12, 13) }),
    task({ id: 'manual', resolvedManually: true, updatedAt: at(2026, 12, 14) }),
  ];

  it('只统计已通过（含人工处理完成），当天内按完成时间排序', () => {
    const by = groupFixedByDay(tasks, null);
    expect(by.get('2026-12-13')?.map((t) => t.id)).toEqual(['early', 'other', 'late']);
    expect(by.get('2026-12-14')?.map((t) => t.id)).toEqual(['manual']);
    expect([...by.values()].flat().some((t) => t.status !== 'done')).toBe(false);
  });

  it('按项目筛选', () => {
    const by = groupFixedByDay(tasks, new Set(['p2']));
    expect([...by.entries()]).toEqual([['2026-12-13', [expect.objectContaining({ id: 'other' })]]]);
  });
});

describe('monthGrid', () => {
  it('从周日开始，整周补齐，标出非本月日期', () => {
    // 2026-12-01 是周二，12-31 是周四：首格 11-29（周日），末格 2027-01-02（周六）
    const g = monthGrid(2026, 11);
    expect(g.length % 7).toBe(0);
    expect(g.length).toBe(35);
    expect(g[0]).toEqual({ key: '2026-11-29', day: 29, inMonth: false });
    expect(g[2]).toEqual({ key: '2026-12-01', day: 1, inMonth: true });
    expect(g[g.length - 1]).toEqual({ key: '2027-01-02', day: 2, inMonth: false });
  });

  it('1 号正好是周日时不补上月', () => {
    // 2026-11-01 是周日
    expect(monthGrid(2026, 10)[0]).toEqual({ key: '2026-11-01', day: 1, inMonth: true });
  });
});

describe('monthSummary', () => {
  it('只算本月，给出总数、有修复的天数和单日最多的一天', () => {
    const by = groupFixedByDay(
      [
        task({ id: 'nov', updatedAt: at(2026, 11, 30) }),
        task({ id: 'a', updatedAt: at(2026, 12, 2) }),
        task({ id: 'b', updatedAt: at(2026, 12, 13) }),
        task({ id: 'c', updatedAt: at(2026, 12, 13, 15) }),
      ],
      null,
    );
    expect(monthSummary(by, 2026, 11)).toEqual({ total: 3, activeDays: 2, peak: { key: '2026-12-13', count: 2 } });
    expect(monthSummary(by, 2027, 0)).toEqual({ total: 0, activeDays: 0, peak: null });
  });
});