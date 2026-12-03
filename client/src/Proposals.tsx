import { useEffect, useRef, useState } from 'react';
import { api, type Observation, type ObserverStatus, type Proposal } from './api.ts';
import { canRemoveProposal, componentRiskRank } from '../../server/observe-types.ts';
import { canRetry, ProposalCard } from './ProposalCard.tsx';

interface Props {
  proposals: Proposal[];
  observations: Observation[];
  status: ObserverStatus | null;
  /** 从问题详情跳过来时要展开的提案 */
  focusId?: string;
}

/** 优化提案：等你批准的在前，其余收进「已处理」；审查进行中显示已用时 */
export function Proposals({ proposals, observations, status, focusId }: Props) {
  // 指定了提案：直接展开它；它可能已经收进「已处理」，一并展开折叠区
  const [expanded, setExpanded] = useState<string | null>(focusId ?? null);
  const [showDone, setShowDone] = useState(!!focusId);
  // 刷新提案页时列表可能还没推送到：等对应的提案出现再滚过去，滚到一次就不再动
  const scrolled = useRef(false);
  const focusLoaded = !!focusId && proposals.some((p) => p.id === focusId);
  useEffect(() => {
    if (!focusId || !focusLoaded || scrolled.current) return;
    const el = document.getElementById(`proposal-${focusId}`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      scrolled.current = true;
    }
  }, [focusId, focusLoaded]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const byRisk = (a: Proposal, b: Proposal) => componentRiskRank(a.component) - componentRiskRank(b.component) || b.at - a.at;
  // 等你处理：待批准、应用中、应用没成功（可重试的，以及文件没还原要人工处理的）、复验退化待回滚、已应用还能复验的；其余收进「已处理」
  const canProbe = (p: Proposal) => p.status === 'applied' && !p.probe && observations.some((o) => p.problemIds.includes(o.id) && o.taskId);
  const unrestored = (p: Proposal) => p.status === 'rolled_back' && p.result?.restored === false;
  const waitingNow = (p: Proposal) => p.status === 'pending' || p.status === 'applying' || canRetry(p) || unrestored(p) || p.probe?.result === 'regressed' || canProbe(p);
  // 本次打开页面期间处理过的提案留在上方：刚点完「应用」就收进折叠区，会看不到它成没成
  const seen = useRef(new Set<string>());
  for (const p of proposals) if (waitingNow(p)) seen.current.add(p.id);
  // 拒绝掉的不再留在上方：它已经没有结果可看
  const needsYou = (p: Proposal) => waitingNow(p) || (seen.current.has(p.id) && p.status !== 'rejected');
  const rank = (p: Proposal) => (p.status === 'pending' || p.status === 'applying' ? 0 : 1);
  const waiting = proposals.filter(needsYou).sort((a, b) => rank(a) - rank(b) || byRisk(a, b));
  const done = proposals.filter((p) => !needsYou(p)).sort((a, b) => b.at - a.at);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setMsg(null);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const card = (p: Proposal) => (
    <div key={p.id} id={`proposal-${p.id}`} className={focusId === p.id ? 'proposal-focus' : undefined}>
      <ProposalCard p={p} observations={observations} status={status} busy={busy} open={expanded === p.id} onToggle={() => setExpanded(expanded === p.id ? null : p.id)} act={act} />
    </div>
  );

  return (
    <div className="proposals">
      <div className="records-toolbar">
        <span className="muted">诊断与修复由 Orca 处理。</span>
        <span className="grow" />
        {msg && <span className="error" role="alert">{msg}</span>}
      </div>
      {waiting.length === 0 && (
        <div className="table-card observer-empty">
          <p><strong>没有等你处理的提案</strong></p>
          <p className="muted">Orca 提交的修复提案会在这里等待确认。</p>
        </div>
      )}
      {waiting.map(card)}
      {done.length > 0 && (
        <>
          <button className={`chip-tab proposals-done-toggle ${showDone ? 'active' : ''}`} aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            已处理（{done.length}）
          </button>
          {showDone && done.some(canRemoveProposal) && (
            <button className="link proposals-clear" disabled={busy} onClick={() => void act(() => api('/api/proposals/clear', 'POST'))} title="删除已拒绝、已失效、已回滚的提案；已应用的保留">
              清理已拒绝与已回滚的
            </button>
          )}
          {showDone && done.map(card)}
        </>
      )}
    </div>
  );
}
