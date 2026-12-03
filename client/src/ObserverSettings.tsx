import { useEffect, useState } from 'react';
import { api, type Settings } from './api.ts';
import { setUsageCollect } from './usage.ts';
import { SaveStatus, useAutoSave } from './useAutoSave.tsx';

type Msg = { text: string; error?: boolean } | null;

/** 项目管理 → 全局设置里的「观察者」分区：总开关、自动诊断开关、代理配置；触发条件用内置默认值，不暴露为设置项 */
export function ObserverSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    api<Settings>('/api/settings').then(setSettings, (e) => setMsg({ text: (e as Error).message, error: true }));
  }, []);
  const o = settings?.observer;
  const set = (patch: Partial<Settings['observer']>) => settings && setSettings({ ...settings, observer: { ...settings.observer, ...patch } });

  // 改完自动保存：勾选、下拉立即生效，输入框停顿后保存
  const state = useAutoSave(o ?? null, async (v) => {
    await api<Settings>('/api/settings', 'PUT', { observer: v });
  });

  return (
    <section className="settings">
      <h2 className="bar-title">观察者</h2>
      <p className="muted">
        采集看板运行和使用记录。诊断与修复由 Orca 处理，已应用的提案可在观察者中复验和回滚。
      </p>
      {!o ? (
        <p className={msg?.error ? 'error' : 'muted'}>{msg?.text ?? '加载中…'}</p>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={o.enabled} onChange={(ev) => set({ enabled: ev.target.checked })} />
            启用观察者（采集运行问题）
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={o.usageCollect}
              onChange={(ev) => {
                set({ usageCollect: ev.target.checked });
                setUsageCollect(ev.target.checked);
              }}
            />
            采集使用事件（只记控件标识与计数/时长，不记任务内容；供观察者「使用洞察」分析摩擦）
          </label>
          <div className="actions">
            <SaveStatus state={state} />
            {msg && <span className={msg.error ? 'error' : 'muted'} role="status">{msg.text}</span>}
            <button
              className="btn btn-outline"
              onClick={() => {
                api<{ cleared: number }>('/api/usage/clear', 'POST').then(
                  (r) => setMsg({ text: `已清空 ${r.cleared} 条使用事件` }),
                  (e) => setMsg({ text: (e as Error).message, error: true }),
                );
              }}
            >
              清空使用数据
            </button>
          </div>
        </>
      )}
    </section>
  );
}
