import { describe, expect, it } from 'vitest';
import { runProcess, runShell } from './shell.ts';

describe('停止代理或测试命令', () => {
  it.skipIf(process.platform !== 'win32')('中止后等待 Windows 子进程树退出', async () => {
    const abort = new AbortController();
    let childPid = 0;
    const result = await runProcess({
      bin: process.execPath,
      args: ['-e', [
        "const { spawn } = require('node:child_process');",
        "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore', windowsHide: true });",
        'console.log(child.pid);',
        'setTimeout(() => {}, 5000);',
      ].join(' ')],
      cwd: process.cwd(), timeoutMs: 5000, signal: abort.signal,
      onLine: (line) => { childPid = Number(line); abort.abort(); },
    });
    expect(childPid).toBeGreaterThan(0);
    expect(result.timedOut).toBe(false);
    expect(() => process.kill(childPid, 0)).toThrow();
  });

  it.each(['agent', 'test'] as const)('已经中止时不启动 %s 子进程', async (kind) => {
    const signal = AbortSignal.abort();
    const lines: string[] = [];
    const code = kind === 'agent'
      ? (await runProcess({
          bin: process.execPath, args: ['-e', 'console.log("child-started")'],
          cwd: process.cwd(), timeoutMs: 3000, signal, onLine: (line) => lines.push(line),
        })).code
      : await runShell('echo child-started', {
          cwd: process.cwd(), timeoutMs: 3000, signal, label: '测试', log: (line) => lines.push(line),
        });
    expect(code).toBeNull();
    expect(lines).not.toContain('child-started');
  });
});
