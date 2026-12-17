import type { TaskBrief } from './api.ts';

/** 修复日历的统计口径：已通过（done）的任务算修好一个，含「已人工处理完成」 */

const pad = (n: number) => String(n).padStart(2, '0');

/** 本地日期键 YYYY-MM-DD：按浏览器所在时区归日，不按 UTC */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 任务算作修好的时刻：服务端记的 doneAt 为准；没有时（服务端还没升级）回退到
 * 门禁结论时间 → 飞书回写时间 → 最后更新时间，与 server/store.ts 的 legacyDoneAt 一致。
 * 人工处理完成的任务跳过门禁时间：它的门禁可能是更早那次没通过的结论。
 */
export function fixedAt(t: TaskBrief): number {
  if (t.doneAt) return t.doneAt;
  if (!t.resolvedManually && t.gate?.at) return t.gate.at;
  return t.writeback?.at || t.updatedAt;
}

/** 已通过的任务按完成日分组，当天内按完成时刻升序；projectIds 为 null 表示全部项目 */
export function groupFixedByDay(tasks: TaskBrief[], projectIds: Set<string> | null): Map<string, TaskBrief[]> {
  const by = new Map<string, TaskBrief[]>();
  const done = tasks
    .filter((t) => t.status === 'done' && (!projectIds || projectIds.has(t.projectId)))
    .sort((a, b) => fixedAt(a) - fixedAt(b));
  for (const t of done) {
    const k = dayKey(fixedAt(t));
    const list = by.get(k);
    if (list) list.push(t);
    else by.set(k, [t]);
  }
  return by;
}

export interface DayCell {
  key: string;
  day: number;
  /** false：上月或下月补齐的日期，置灰显示 */
  inMonth: boolean;
}

/** 月视图格子：从周日开始，前后补齐成整周；month 从 0 开始（与 Date 一致） */
export function monthGrid(year: number, month: number): DayCell[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  const last = new Date(year, month + 1, 0);
  const total = Math.ceil((first.getDay() + last.getDate()) / 7) * 7;
  const cells: DayCell[] = [];
  for (let i = 0; i < total; i++) {
    // 用年月日构造而不是加毫秒：避开夏令时切换日少一小时导致重复日期
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({ key: dayKey(d.getTime()), day: d.getDate(), inMonth: d.getMonth() === month });
  }
  return cells;
}

export interface MonthSummary {
  total: number;
  activeDays: number;
  /** 单日修复最多的一天；并列时取较早的一天；本月没有修复为 null */
  peak: { key: string; count: number } | null;
}

/** 本月汇总：只算本月日期，不含月视图里补齐的前后几天 */
export function monthSummary(by: Map<string, TaskBrief[]>, year: number, month: number): MonthSummary {
  const prefix = `${year}-${pad(month + 1)}-`;
  let total = 0;
  let activeDays = 0;
  let peak: MonthSummary['peak'] = null;
  for (const [key, list] of [...by.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!key.startsWith(prefix) || !list.length) continue;
    total += list.length;
    activeDays++;
    if (!peak || list.length > peak.count) peak = { key, count: list.length };
  }
  return { total, activeDays, peak };
}