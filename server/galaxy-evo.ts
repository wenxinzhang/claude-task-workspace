import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { git } from './git.ts';
import type { Store } from './store.ts';
import type { Project, Task } from './types.ts';

export const SOFTWARE = 'wenxinzhang/claude-task-workspace';
const REQUEST_ID = /^evo-[0-9]{8}-[0-9a-f]{8}$/;

export interface EvoReport {
  attempt_ref: string;
  outcome: 'passed' | 'failed';
  reason: string;
  changed_files: string[];
  gate: 'pass' | 'fail' | 'unverified' | null;
  tests: { exit_code: number | null } | null;
  merged: false;
}

export interface EvoTaskLink {
  id: string;
  workdir: string;
  claimed: boolean;
  pending: EvoReport[];
}

type Target = { projectId: string; workdir: string };
type Receipt = { id: string; status: string; attempts: number; feedback?: string };
type WindowRequest = (input: Record<string, unknown>) => Promise<Receipt>;

export function assertEvoProject(project: Project, workdir: string) {
  if (!path.isAbsolute(project.workdir) || fs.realpathSync.native(project.workdir) !== workdir || project.archived) {
    throw new Error('Evo 项目的工作目录与本机授权目录不一致');
  }
  if (project.exec.autoCommit || project.exec.useBranch || project.exec.autoConfirm || project.exec.autoStart || project.exec.scheduleEnabled) {
    throw new Error('Evo 隔离项目须关闭自动提交、新建分支、自动确认、自动开工和定时启动');
  }
}

/** 只使用本机配对文件中的证书及窗口凭据，固定投递端点。 */
export function loadEvoDispatch(store: Store, file: string | undefined) {
  if (!file) return;
  const { origin, certificate, token, role, projectId, workdir } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (role !== 'window' || typeof token !== 'string' || !token || typeof certificate !== 'string' || !certificate ||
      typeof projectId !== 'string' || !projectId || typeof workdir !== 'string' || !path.isAbsolute(workdir)) {
    throw new Error('Evo 窗口配对文件缺少凭据或本机项目配置');
  }
  const endpoint = new URL(origin);
  if (endpoint.protocol !== 'https:' || endpoint.origin !== origin) throw new Error('Evo 窗口地址须为 HTTPS Origin');
  const target = { projectId, workdir: fs.realpathSync.native(workdir) };
  const relativeConfig = path.relative(target.workdir, fs.realpathSync.native(file));
  if (!path.isAbsolute(relativeConfig) && relativeConfig.split(path.sep)[0] !== '..') {
    throw new Error('Evo ???????????????');
  }
  const request: WindowRequest = (input) => new Promise((resolve, reject) => {
    const body = JSON.stringify(input);
    const req = https.request(new URL('/v1/windows/tasks', endpoint), {
      method: 'POST', ca: certificate, signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      res.setEncoding('utf8');
      res.on('error', reject);
      let response = '';
      res.on('data', (chunk: string) => {
        response += chunk;
        if (response.length > 32_000) res.destroy(new Error('Evo 窗口响应过长'));
      });
      res.on('end', () => {
        const status = res.statusCode ?? 500;
        if (status < 200 || status >= 300) return reject(new Error(`Evo 窗口拒绝操作（HTTP ${status}）`));
        try {
          const receipt = JSON.parse(response);
          if (receipt?.id !== input.id && input.operation === 'evo-claim') throw new Error('Evo 窗口返回了其他请求');
          if (typeof receipt?.id !== 'string' || typeof receipt.status !== 'string' || !Number.isInteger(receipt.attempts)) {
            throw new Error('Evo 窗口回执无效');
          }
          resolve(receipt);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
  return createEvoDispatch(store, target, request, async () => {
    const [root, remote] = await Promise.all([
      git(['rev-parse', '--show-toplevel'], target.workdir), git(['remote', 'get-url', 'origin'], target.workdir),
    ]);
    const expected = [`https://github.com/${SOFTWARE}`, `git@github.com:${SOFTWARE}`, `ssh://git@github.com/${SOFTWARE}`];
    if (fs.realpathSync.native(root.trim()) !== target.workdir || !expected.includes(remote.trim().replace(/\.git$/, ''))) {
      throw new Error('Evo 工作目录不是约定的缺陷看板仓库');
    }
  });
}

export function createEvoDispatch(store: Store, target: Target, request: WindowRequest, verifyRepo = async () => {}) {
  const claiming = new Map<string, Promise<{ taskId: string; id: string }>>();
  const reporting = new Map<string, Promise<Receipt | undefined>>();
  const find = (id: string) => store.list().find((task) => task.evo?.id === id);

  async function claim(id: string) {
    if (!REQUEST_ID.test(id)) throw new Error('请提供单条 Evo 请求 ID');
    const project = store.getProject(target.projectId);
    if (!project) throw new Error('Evo 项目不存在');
    assertEvoProject(project, target.workdir);
    const active = claiming.get(id);
    if (active) return active;
    const operation = (async () => {
      await verifyRepo();
      const task = find(id) ?? store.create({
        projectId: project.id, title: `Evo ${id}`, description: '', source: 'manual',
        evo: { id, workdir: target.workdir, claimed: false, pending: [] },
      });
      if (task.projectId !== target.projectId || task.evo!.workdir !== target.workdir) throw new Error('Evo 请求已绑定其他项目或目录');
      if (!task.evo!.claimed) {
        store.flush(); // 先保存任务 ID，断线后使用原 ID 领取。
        const receipt = await request({ operation: 'evo-claim', software: SOFTWARE, id, external_key: task.id });
        if (receipt.id !== id || typeof receipt.feedback !== 'string') throw new Error('Evo 领取回执无效');
        store.update(task.id, { description: receipt.feedback, evo: { ...task.evo!, claimed: true } });
        store.flush();
      }
      return { taskId: task.id, id };
    })().finally(() => { claiming.delete(id); });
    claiming.set(id, operation);
    return operation;
  }

  function record(taskId: string) {
    const task = store.get(taskId);
    const link = task?.evo;
    if (!task || !link?.claimed || task.projectId !== target.projectId || link.workdir !== target.workdir) return;
    const { gate, status } = task;
    const result: EvoReport = {
      attempt_ref: randomUUID(), outcome: gate?.verdict === 'pass' && status !== 'blocked' ? 'passed' : 'failed',
      reason: gate ? `看板本轮状态 ${status}，门禁 ${gate.verdict}` : `看板本轮状态 ${status}，未到达门禁`,
      changed_files: gate?.changedFiles?.slice(0, 500).filter((file) => file.length <= 400) ?? [],
      gate: gate?.verdict ?? null,
      tests: gate?.testCommand ? { exit_code: gate.testCommand.exitCode } : null,
      merged: false,
    };
    store.update(task.id, { evo: { ...link, pending: [...link.pending, result] } });
    store.flush();
  }

  function retry(id: string) {
    const task = find(id);
    if (!task?.evo?.claimed || task.projectId !== target.projectId || task.evo.workdir !== target.workdir) {
      throw new Error('该 Evo 请求未绑定到当前项目');
    }
    const active = reporting.get(id);
    if (active) return active;
    const operation = deliver(task).finally(() => { reporting.delete(id); });
    reporting.set(id, operation);
    return operation;
  }

  async function deliver(task: Task) {
    let receipt: Receipt | undefined;
    for (const result of task.evo!.pending) {
      receipt = await request({ operation: 'evo-report', software: SOFTWARE, external_key: task.id, ...result });
      if (receipt.id !== task.evo!.id) throw new Error('Evo 回报回执指向其他请求');
      const link = store.get(task.id)?.evo;
      if (!link) throw new Error('回报时任务已被移除');
      store.update(task.id, { evo: { ...link, pending: link.pending.filter((entry) => entry.attempt_ref !== result.attempt_ref) } });
      store.flush();
    }
    return receipt;
  }

  return { claim, record, retry };
}
