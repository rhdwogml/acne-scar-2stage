import { spawnSync } from 'node:child_process';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const serviceOrigin = new URL(process.env.VITE_SERVICE_ORIGIN ?? 'https://painkiller-scar-guide.pogoo.workers.dev');
if (serviceOrigin.protocol !== 'https:' || serviceOrigin.username || serviceOrigin.password
  || serviceOrigin.pathname !== '/' || serviceOrigin.search || serviceOrigin.hash) {
  throw new Error('VITE_SERVICE_ORIGIN에는 HTTPS 원점만 지정해 주세요.');
}
process.env.VITE_SERVICE_ORIGIN = serviceOrigin.origin;

function runNode(relativePath, args = []) {
  const result = spawnSync(process.execPath, [path.join(workspace, relativePath), ...args], {
    cwd: workspace,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${relativePath} 실행에 실패했습니다.`);
}

runNode('scripts/copy-runtime.mjs');
runNode('node_modules/typescript/bin/tsc', ['--noEmit']);
await build({
  root: workspace,
  mode: 'android',
  publicDir: false,
  build: { outDir: 'dist-android', emptyOutDir: true },
});
const runtime = path.join(workspace, 'dist-android/runtime');
await mkdir(runtime, { recursive: true });
await cp(path.join(workspace, 'public/runtime'), runtime, { recursive: true });
console.log(`Android 서비스 원점 ${serviceOrigin.origin}`);
