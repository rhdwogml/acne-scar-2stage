import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null || !child.pid) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
    }
  }
  process.exit(code);
}

function start(relativePath, args) {
  const child = spawn(process.execPath, [path.join(workspace, relativePath), ...args], {
    cwd: workspace,
    stdio: 'inherit',
    env: process.env,
    windowsHide: true,
  });
  children.push(child);
  child.on('error', (error) => { console.error(error.message); stop(1); });
  child.on('exit', (code) => { if (!stopping) stop(code ?? 1); });
}

async function requireAvailablePort(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', () => reject(new Error(`${port} 포트가 사용 중입니다. 기존 개발 서버를 종료해 주세요.`)));
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

try {
  await requireAvailablePort(8787);
  await requireAvailablePort(5173);
  start('node_modules/wrangler/bin/wrangler.js', ['dev', '--ip', '127.0.0.1', '--port', '8787']);
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch('http://127.0.0.1:8787/models/manifest.json', { signal: AbortSignal.timeout(1000) });
      ready = response.ok;
    } catch { /* Wrangler is starting. */ }
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('Worker 개발 서버가 준비되지 않았습니다.');
  start('node_modules/vite/bin/vite.js', ['--host', '127.0.0.1', '--port', '5173', '--strictPort']);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  stop(1);
}
