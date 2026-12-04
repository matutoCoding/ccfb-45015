// E2E 编排:构建 -> 启动 vite preview -> 运行 Playwright -> 关闭服务器
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4317;

function run(cmd: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('exit', (code) => (code === 0 ? resolve(code ?? 0) : reject(new Error(`${cmd} exited ${code}`))));
    child.on('error', reject);
  });
}

async function waitForServer(url: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // 尚未就绪
    }
    if (Date.now() - start > timeoutMs) throw new Error('preview 服务器启动超时');
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function main() {
  await run('npm', ['run', 'build']);
  const preview = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  try {
    await waitForServer(`http://localhost:${PORT}/`);
    process.env.E2E_TARGET = `http://localhost:${PORT}/`;
    await run('node', ['--experimental-strip-types', 'test/e2e/render.e2e.ts']);
  } finally {
    preview.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
