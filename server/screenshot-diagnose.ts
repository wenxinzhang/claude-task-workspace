import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import { MAX_UPLOAD_BYTES, type AttachmentCache } from './attachments.ts';
import type { Observer } from './observer.ts';

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 上传截图并保留原文，诊断由 Orca 处理；历史截图仍可查看和删除。 */
export function registerScreenshotRoutes(app: Express, observer: Observer, deps: { attachments: AttachmentCache }): void {
  app.post('/api/observations/screenshot-diagnose', express.raw({ type: 'image/*', limit: MAX_UPLOAD_BYTES }), (req: Request, res: Response) => {
    try {
      if (!observer.status().enabled) throw new Error('观察者未开启');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Error('请上传图片文件');
      const type = String(req.headers['content-type'] ?? '').split(';')[0].trim();
      let name = 'image';
      try {
        name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'image'));
      } catch {
        // 文件名编码异常时用默认名
      }
      const att = deps.attachments.saveUpload(req.body, name, type);
      const page = String(req.query.page ?? '').slice(0, 64);
      const note = String(req.query.note ?? '').slice(0, 2000);
      const observation = observer.observations.add({
        projectId: '',
        kind: 'screenshot_finding',
        severity: 'warn',
        title: '看板截图观察',
        detail: note,
        context: { screenshotToken: att.token, ...(page ? { stage: page } : {}) },
        source: 'code',
        attribution: 'tool',
      });
      res.json({ started: true, token: att.token, observationId: observation.id });
    } catch (e) {
      res.status(400).json({ error: errorMessage(e) });
    }
  });
  const fileOf = (token: string): string => {
    if (!/^local_[a-f0-9]{32}$/.test(token)) throw new Error('截图标识不合法');
    if (!fs.existsSync(deps.attachments.dir)) throw new Error('截图不存在');
    const hit = fs.readdirSync(deps.attachments.dir).find((f) => f.startsWith(`${token}.`));
    if (!hit) throw new Error('截图不存在');
    return path.join(deps.attachments.dir, hit);
  };
  app.get('/api/observations/screenshot/:token', (req, res) => {
    try {
      res.sendFile(fileOf(req.params.token));
    } catch (e) {
      res.status(400).json({ error: errorMessage(e) });
    }
  });
  app.delete('/api/observations/screenshot/:token', (req, res) => {
    try {
      fs.rmSync(fileOf(req.params.token), { force: true });
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: errorMessage(e) });
    }
  });
}
