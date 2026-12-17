import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveCli } from './shell.ts';
import type { Provider } from './types.ts';

type LinkedProvider = Extract<Provider, 'claude' | 'codex'>;

interface Binding {
  projectId: string;
  automationId: string;
}

export function orcaProviderBinding(env = process.env): Binding | undefined {
  const projectId = env.ABU_ORCA_PROVIDER_PROJECT_ID?.trim();
  const automationId = env.ABU_ORCA_PROVIDER_AUTOMATION_ID?.trim();
  const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (projectId && automationId && id.test(projectId) && id.test(automationId)) return { projectId, automationId };
}

const exec = promisify(execFile);

async function callOrca(id: string, action: string[]) {
  const { bin, prefix } = resolveCli('orca', 'ORCA_BIN');
  const env = { ...process.env };
  delete env.ABU_ORCA_OBSERVER_WEBHOOK;
  const { stdout } = await exec(bin, [...prefix, 'automations', action[0], id, ...action.slice(1), '--json'], {
    env, timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024,
  });
  const response = JSON.parse(stdout);
  if (!response.ok || response.result?.automation?.id !== id) throw new Error('Orca 返回了无效的自动化信息');
  return response.result.automation.agentId as string;
}

async function readOrcaProvider(id: string): Promise<string> {
  try {
    return await callOrca(id, ['show']);
  } catch {
    throw new Error('无法读取 Orca 的代理设置，请检查 Orca 连接');
  }
}

async function editOrcaProvider(id: string, provider: LinkedProvider): Promise<void> {
  try {
    try {
      if (await callOrca(id, ['edit', '--agent', provider]) === provider) return;
    } catch {
      // 编辑响应丢失或超时后，按实际保存状态判定。
    }
    if (await readOrcaProvider(id) === provider) return;
  } catch {
    // 不把 Orca 进程的原始输出或环境中的凭据返回给页面。
  }
  throw new Error('无法确认 Orca 已切换代理，请检查 Orca 连接后重试');
}

const isLinkedProvider = (provider: string): provider is LinkedProvider => provider === 'claude' || provider === 'codex';

export function createOrcaProviderLink(
  binding = orcaProviderBinding(),
  edit: (id: string, provider: LinkedProvider) => Promise<void> = editOrcaProvider,
  read: (id: string) => Promise<string> = readOrcaProvider,
) {
  let switching: Promise<void> | undefined;
  let refreshing: Promise<void> | undefined;
  let revision = 0;
  const isLinked = (projectId: string) => projectId === binding?.projectId;
  return {
    isLinked,
    refresh(projectId: string, current: () => Provider | undefined, save: (provider: LinkedProvider) => void): Promise<void> {
      if (!binding || !isLinked(projectId)) return Promise.resolve();
      refreshing ??= (async () => {
        for (;;) {
          if (switching) await switching;
          const started = revision;
          const provider = await read(binding.automationId);
          if (started !== revision) continue;
          if (!isLinkedProvider(provider)) throw new Error('与看板联动的 Orca 自动化仅支持 Claude Code 和 Codex CLI');
          const selected = current();
          if (selected && selected !== provider) save(provider);
          return;
        }
      })().finally(() => { refreshing = undefined; });
      return refreshing;
    },
    async update<T>(projectId: string, current: Provider, next: Provider | undefined, save: () => T): Promise<T> {
      if (!binding || !isLinked(projectId) || next === undefined) return save();
      if (switching) throw new Error('代理正在切换，请等当前操作结束后再试');
      if (next === current) return save();
      if (!isLinkedProvider(next)) throw new Error('与 Orca 联动的项目仅支持 Claude Code 和 Codex CLI');
      revision++;
      let finish!: () => void;
      switching = new Promise<void>((resolve) => { finish = resolve; });
      try {
        await edit(binding.automationId, next);
        try {
          return save();
        } catch (error) {
          if (isLinkedProvider(current)) {
            try {
              await edit(binding.automationId, current);
            } catch {
              throw new Error('看板保存失败，且未能确认 Orca 已恢复，请核对双方代理后重试');
            }
          }
          throw error;
        }
      } finally {
        switching = undefined;
        finish();
      }
    },
  };
}
