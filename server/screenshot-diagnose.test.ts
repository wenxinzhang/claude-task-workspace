import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { AttachmentCache } from './attachments.ts';
import { DEFAULT_OBSERVER_SETTINGS } from './observe-types.ts';
import { createObserver } from './observer.ts';
import { Queue } from './queue.ts';
import { Store } from './store.ts';
import { registerScreenshotRoutes } from './screenshot-diagnose.ts';

const cleanups: (() => void)[] = [];
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 400));
  for (const fn of cleanups.splice(0)) fn();
});

describe('截图采集路由', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  function routeSetup(opts: { enabled?: boolean } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-shot-route-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = new Store(path.join(root, 'data'));
    const queue = new Queue(store, undefined, async () => {
      throw new Error('本测试不执行任务');
    });
    const settings = () => ({ observer: { ...DEFAULT_OBSERVER_SETTINGS, enabled: opts.enabled !== false } });
    const observer = createObserver({ root, store, queue, deployer: { allStatus: () => ({}) }, getSettings: settings, spawnApply: () => {} });
    const attachments = new AttachmentCache(path.join(root, 'data', 'attachments'), () => ({ appId: '', appSecret: '' }));
    const app = express();
    registerScreenshotRoutes(app, observer, { attachments });
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    cleanups.push(() => {
      server.close();
      observer.dispose();
    });
    return { root, observer, attachments, base: `http://127.0.0.1:${port}` };
  }

  const upload = (base: string, query = '') =>
    fetch(`${base}/api/observations/screenshot-diagnose${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-File-Name': 'shot.png' },
      body: png,
    });

  it('上传即入台账，无模型调用；截图可读取可删除', async () => {
    const ctx = routeSetup();
    const r = await upload(ctx.base, '?page=board&note=' + encodeURIComponent('点了没反应'));
    expect(r.status).toBe(200);
    const { started, token } = await r.json();
    expect(started).toBe(true);
    expect(token).toMatch(/^local_[a-f0-9]{32}$/);
    const list = ctx.observer.observations.list({ kind: 'screenshot_finding' });
    expect(list).toHaveLength(1);
    expect(list[0].severity).toBe('warn');
    expect(list[0].detail).toBe('点了没反应');
    expect(list[0].orcaNotifyAt).toBeDefined();
    expect(list[0].context.screenshotToken).toBe(token);
    const img = await fetch(`${ctx.base}/api/observations/screenshot/${token}`);
    expect(img.status).toBe(200);
    expect(Buffer.from(await img.arrayBuffer())).toEqual(png);
    expect((await fetch(`${ctx.base}/api/observations/screenshot/${token}`, { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(`${ctx.base}/api/observations/screenshot/${token}`)).status).toBe(400);
  });

  it('非法 token、非图片体、观察者未开启都拒绝', async () => {
    const ctx = routeSetup();
    // 路径穿越被 URL 规范化挡在路由外（404）或形状校验拒绝（400），都不能拿到文件
    expect([400, 404]).toContain((await fetch(`${ctx.base}/api/observations/screenshot/../etc`)).status);
    expect((await fetch(`${ctx.base}/api/observations/screenshot/local_zz`)).status).toBe(400);
    const noImage = await fetch(`${ctx.base}/api/observations/screenshot-diagnose`, { method: 'POST', headers: { 'Content-Type': 'image/png' } });
    expect(noImage.status).toBe(400);
    const off = routeSetup({ enabled: false });
    expect((await upload(off.base)).status).toBe(400);
  });

});
