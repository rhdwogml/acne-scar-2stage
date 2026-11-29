/**
 * 표 파일 읽기: CSV와 엑셀(.xlsx)을 외부 패키지 없이 읽어 "행 배열"로 돌려준다.
 * 첫 행은 머리글이다. 엑셀은 첫 번째 시트만 읽는다.
 */
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

export type Table = string[][];

/** RFC 4180 CSV. 따옴표 안의 쉼표·줄바꿈, "" 이스케이프, 맨 앞 BOM을 처리한다 */
export function parseCsv(text: string): Table {
  const s = text.replace(/^\uFEFF/, "");
  const rows: Table = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** zip 안의 파일들을 이름 → 내용으로 꺼낸다 (xlsx는 zip이다) */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("엑셀(zip) 파일이 아니거나 손상되었습니다");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 목록을 읽지 못했습니다");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const decode = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
    e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : e === "quot" ? '"' : e === "apos" ? "'"
      : String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

/** <t> 글자를 모두 이어 붙인다 (서식이 섞인 칸은 <r><t>로 쪼개져 있다) */
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join("");

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

export function parseXlsx(buf: Buffer): Table {
  const files = unzip(buf);
  const str = (name: string) => files.get(name)?.toString("utf8");

  const shared = [...(str("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));

  // 첫 번째 시트의 파일 경로 찾기
  const wb = str("xl/workbook.xml") ?? "";
  const rid = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const rels = str("xl/_rels/workbook.xml.rels") ?? "";
  const target = rid ? [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${rid}"`))?.match(/Target="([^"]+)"/)?.[1] : undefined;
  const path = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target}`) : "xl/worksheets/sheet1.xml";
  const sheet = str(path);
  if (!sheet) throw new Error(`엑셀 시트를 찾지 못했습니다 (${path})`);

  const rows: Table = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const t = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const val = t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? texts(body) : v !== undefined ? decode(v) : "";
      const at = ref ? colIndex(ref) : row.length;
      while (row.length < at) row.push("");
      row[at] = val;
    }
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }
  return rows;
}

export function readTable(path: string): Table {
  const buf = readFileSync(path);
  if (/\.xlsx$/i.test(path)) return parseXlsx(buf);
  if (/\.csv$/i.test(path)) return parseCsv(buf.toString("utf8"));
  throw new Error(`${path}: .csv 또는 .xlsx 파일만 읽습니다 (.xls는 엑셀에서 .xlsx로 다시 저장해 주세요)`);
}
