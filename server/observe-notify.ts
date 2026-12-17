import type { ObservationStore } from './observe.ts';

/** 地址由服务入口显式传入，不进入接口、台账或日志。 */
export function observerWebhook(raw?: string): URL | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) return url;
  } catch {
    // 配置无效时仍正常采集，保留待通知记录。
  }
}

/** 服务启动时只读取一次，避免执行器和测试子进程继承通知凭据。 */
export function takeObserverWebhook(env = process.env): URL | undefined {
  const raw = env.ABU_ORCA_OBSERVER_WEBHOOK;
  delete env.ABU_ORCA_OBSERVER_WEBHOOK;
  return observerWebhook(raw);
}

export function wireOrcaObserver(
  observations: ObservationStore,
  url: URL | undefined,
  enabled: () => boolean,
): () => void {
  if (!url) return () => {};
  let running = false;
  let disposed = false;
  const send = async () => {
    if (disposed || running || !enabled()) return;
    running = true;
    try {
      for (const record of observations.pendingOrcaNotifications()) {
        if (disposed || !enabled()) break;
        const current = observations.get(record.id);
        if (current?.status !== 'new' || current.orcaNotifyAt !== record.orcaNotifyAt) continue;
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: 'auto_bug_upload', action: 'observation.new', observationId: record.id }),
            signal: AbortSignal.timeout(5000),
            redirect: 'error',
          });
          await response.body?.cancel();
          // 只记推送成功；交接完成以 Orca 回执为准，超时没回执由 pendingOrcaNotifications 安排重发
          if (response.ok && !disposed) observations.markOrcaSent(record.id, record.orcaNotifyAt!);
        } catch {
          // 网络失败不打断采集，下轮重试同一编号。
        }
      }
    } finally {
      running = false;
    }
  };
  const wake = () => { void send(); };
  observations.on('new-observation', wake);
  const retry = setInterval(wake, 30_000);
  retry.unref();
  queueMicrotask(wake);
  return () => {
    disposed = true;
    clearInterval(retry);
    observations.off('new-observation', wake);
  };
}
