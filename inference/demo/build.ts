/** 데모 페이지를 demo/dist 에 만든다: main.ts 를 한 파일로 묶고 ONNX Runtime 의 wasm 파일을 옆에 복사한다. */
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
mkdirSync(dist, { recursive: true });
await build({ entryPoints: [join(here, "main.ts")], bundle: true, format: "esm", target: "es2022", outfile: join(dist, "main.js"), logLevel: "info" });
const ortDist = join(here, "..", "node_modules", "onnxruntime-web", "dist");
for (const f of readdirSync(ortDist)) {
  if (/^ort-wasm-simd-threaded(\.jsep)?\.(wasm|mjs)$/.test(f)) cpSync(join(ortDist, f), join(dist, f));
}
