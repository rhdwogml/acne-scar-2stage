/**
 * 데모 페이지용 작은 정적 서버 (개발용).  npm run demo 가 실행한다.
 *   /            → inference/demo/index.html
 *   /dist/*      → inference/demo/dist/ (esbuild 가 만든 파일, ONNX Runtime 의 .wasm 포함)
 *   /models/*    → models/
 * 여러 스레드를 쓸 수 있게 교차 출처 격리 헤더(COOP, COEP)를 붙인다.
 * 같은 와이파이의 휴대폰에서 열려면 http://<PC IP>:4173 으로 접속한다.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const roots: [string, string][] = [
  ["/models/", join(here, "..", "..", "models")],
  ["/dist/", join(here, "dist")],
];
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
  ".wasm": "application/wasm", ".onnx": "application/octet-stream",
};
const port = Number(process.env.PORT) || 4173;

createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  let file = path === "/" ? join(here, "index.html") : "";
  for (const [prefix, root] of roots) {
    if (!path.startsWith(prefix)) continue;
    const candidate = normalize(join(root, path.slice(prefix.length)));
    if (candidate.startsWith(root + sep)) file = candidate;   // 폴더 밖으로 나가는 경로는 막는다
  }
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Content-Length": statSync(file).size,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).pipe(res);
}).listen(port, () => console.log(`http://localhost:${port}`));
