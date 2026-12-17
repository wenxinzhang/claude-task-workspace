import { useMemo, useState } from 'react';
import type { Project, TaskBrief } from './api.ts';
import { dayKey, fixedAt, groupFixedByDay, monthGrid, monthSummary } from './calendar-stats.ts';
import { Icon } from './Icon.tsx';

interface Props {
  /** 未归档的项目：筛选项与色标都按它的顺序分配 */
  projects: Project[];
  /** 所有项目的任务，筛选在页内做 */
  tasks: TaskBrief[];
  onOpenTask: (projectId: string, taskId: string) => void;
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** 每格最多列几条，多出来的收成 +N */
const MAX_IN_CELL = 3;
/** 项目色标：按项目在列表里的位置轮流取 */
const PROJECT_COLORS = ['var(--blue)', 'var(--ok)', 'var(--purple)', 'var(--warn)', 'var(--primary)', 'var(--gray-text)'];

const fmtTime = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 修复日历：按天统计已通过的任务（含人工处理完成），默认汇总全部项目 */
export function Calendar({ projects, tasks, onOpenTask }: Props) {
  const now = new Date();
  const [cursor, setCursor] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [filter, setFilter] = useState<'all' | string>('all');
  // 点了 +N 的那一天：整格展开列出全部
  const [expanded, setExpanded] = useState<string | null>(null);

  const color = useMemo(() => new Map(projects.map((p, i) => [p.id, PROJECT_COLORS[i % PROJECT_COLORS.length]])), [projects]);
  const nameOf = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  // 选中的项目被归档或删除后回到全部项目
  const effective = filter !== 'all' && color.has(filter) ? filter : 'all';
  const scope = useMemo(() => new Set(effective === 'all' ? projects.map((p) => p.id) : [effective]), [effective, projects]);

  const byDay = useMemo(() => groupFixedByDay(tasks, scope), [tasks, scope]);
  const cells = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const sum = useMemo(() => monthSummary(byDay, cursor.y, cursor.m), [byDay, cursor]);
  const today = dayKey(Date.now());

  const shift = (delta: number) => {
    setExpanded(null);
    setCursor(({ y, m }) => {
      const d = new Date(y, m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });
  };
  const goToday = () => {
    setExpanded(null);
    setCursor({ y: now.getFullYear(), m: now.getMonth() });
  };
  const peakLabel = sum.peak ? `${Number(sum.peak.key.slice(8))} 日 · ${sum.peak.count} 个` : '—';

  return (
    <div className="calendar-page">
      <div className="cal-head">
        <h1 className="cal-title">
          {cursor.y}年{cursor.m + 1}月
        </h1>
        <div className="cal-nav" role="group" aria-label="切换月份">
          <button className="btn btn-ghost sm" onClick={() => shift(-1)} aria-label="上一月" title="上一月">
            <Icon name="chevron" size={14} className="cal-chev-left" />
          </button>
          <button className="btn btn-ghost sm" onClick={goToday}>
            今天
          </button>
          <button className="btn btn-ghost sm" onClick={() => shift(1)} aria-label="下一月" title="下一月">
            <Icon name="chevron" size={14} className="cal-chev-right" />
          </button>
        </div>
        <div className="cal-summary" aria-label="本月汇总">
          <span>
            本月修复 <b>{sum.total}</b>
          </span>
          <span>
            有修复 <b>{sum.activeDays}</b> 天
          </span>
          <span>
            单日最多 <b>{peakLabel}</b>
          </span>
        </div>
      </div>

      <div className="cal-filter" role="group" aria-label="按项目筛选">
        <button className={`cal-chip ${effective === 'all' ? 'on' : ''}`} aria-pressed={effective === 'all'} onClick={() => setFilter('all')}>
          全部项目
        </button>
        {projects.map((p) => (
          <button key={p.id} className={`cal-chip ${effective === p.id ? 'on' : ''}`} aria-pressed={effective === p.id} onClick={() => setFilter(p.id)}>
            <span className="cal-dot" style={{ background: color.get(p.id) }} aria-hidden />
            {p.name}
          </button>
        ))}
      </div>

      <div className="cal-grid" role="grid" aria-label={`${cursor.y}年${cursor.m + 1}月修复日历`}>
        {WEEK.map((w) => (
          <div key={w} className="cal-week" role="columnheader">
            {w}
          </div>
        ))}
        {cells.map((c) => {
          const list = byDay.get(c.key) ?? [];
          const open = expanded === c.key;
          const shown = open ? list : list.slice(0, MAX_IN_CELL);
          const more = list.length - shown.length;
          return (
            <div key={c.key} role="gridcell" className={`cal-cell ${c.inMonth ? '' : 'out'} ${c.key === today ? 'today' : ''} ${open ? 'open' : ''}`}>
              <div className="cal-cell-head">
                <span className="cal-day">{c.day === 1 ? `${Number(c.key.slice(5, 7))}月1日` : c.day}</span>
                {list.length > 0 && (
                  <span className="cal-count" title={`当天修复 ${list.length} 个`}>
                    {list.length}
                  </span>
                )}
              </div>
              {shown.map((t) => (
                <button
                  key={t.id}
                  className="cal-item"
                  style={{ ['--pc' as string]: color.get(t.projectId) }}
                  onClick={() => onOpenTask(t.projectId, t.id)}
                  title={`${nameOf.get(t.projectId) ?? ''} · ${fmtTime(fixedAt(t))}${t.resolvedManually ? ' · 人工处理完成' : ''}\n${t.title}`}
                >
                  <span className="cal-item-text">{t.title}</span>
                </button>
              ))}
              {more > 0 && (
                <button className="cal-more" onClick={() => setExpanded(c.key)} aria-label={`展开当天其余 ${more} 个`}>
                  +{more}
                </button>
              )}
              {open && list.length > MAX_IN_CELL && (
                <button className="cal-more" onClick={() => setExpanded(null)}>
                  收起
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}