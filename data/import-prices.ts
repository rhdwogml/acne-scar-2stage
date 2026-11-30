/**
 * 수집한 가격표(CSV·엑셀)를 계약 모양(PriceFile)으로 바꾼다.
 * 형식이 조금 달라도 읽고, 자동으로 정할 수 없는 행은 버리지 않고 "확인 필요" 표로 보낸다.
 *
 *   node data/import-prices.ts 수집표1.xlsx 수집표2.csv
 *   node data/import-prices.ts 인천.xlsx --region 인천          ← 지역 열이 없는 파일
 *
 * 결과
 *   data/prices.json               평균에 쓰는 가격 (contract/check.ts 통과)
 *   outputs/price_review.csv       확인 필요한 행 (엑셀로 열림). 정한 결과는 import-rules.json의 decisions에 적기
 *
 * 매번 모든 원본 파일을 한꺼번에 넣어 다시 만든다. prices.json을 손으로 고치지 않는다.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { PriceEntry, PriceFile, Region, TreatmentId, TreatmentMapping } from "../contract/types.ts";
import { REGIONS } from "../contract/types.ts";
import { checkPrices } from "../contract/check.ts";
import { priceStat } from "../recommend/price.ts";
import { readTable, type Table } from "./table.ts";

export interface ImportRules {
  decisions: Record<string, TreatmentId | "exclude">;
  ambiguous: string[];
  extra_aliases: Partial<Record<TreatmentId, string[]>>;
  exclude: string[];
  /** --demo 때만: ambiguous 이름 → 대략 이 시술로 친다 */
  demo_guess?: Record<string, TreatmentId>;
}

export interface ReviewRow {
  file: string;
  row: number;
  clinic: string;
  treatment_raw: string;
  price: string;
  reason: string;
  /** 자동 분류가 찾은 후보 (있으면) */
  candidates: string;
}

export interface ImportResult {
  entries: PriceEntry[];
  review: ReviewRow[];
  /** 지역만 계약에 없어서 빠진 행 수 (지역별) */
  region_only: Record<string, number>;
  vat: Record<string, number>;
}

/* ───────── 머리글 알아보기 ───────── */

const HEADERS: Record<string, string[]> = {
  region: ["region", "지역"],
  clinic: ["clinic", "병원", "병원명", "병원명·지점", "병원명/지점", "병원이름", "의원"],
  treatment_raw: ["treatment_raw", "시술명", "시술명·구성", "시술명/구성", "시술", "상품명"],
  treatment: ["treatment", "시술id", "id"],
  price: ["price", "가격", "금액"],
  /** 가격이 "최저 50,000원~"처럼 글자로만 적힌 열 (price 칸이 비었을 때 씀) */
  price_text: ["가격표기", "가격 표기", "표시가격"],
  regular: ["일반가", "정가", "정상가", "regular_price"],
  promo: ["이벤트가", "할인가", "프로모션가", "event_price", "promotion_price"],
  is_promotion: ["is_promotion", "이벤트", "프로모션", "이벤트여부", "할인여부"],
  price_unit: ["price_unit", "단위", "가격기준", "가격단위"],
  sessions: ["시술횟수", "횟수", "sessions"],
  vat: ["vat", "부가세"],
  source: ["source", "출처", "url", "링크", "출처url", "출처 URL"],
  date: ["checked_date", "collected_month", "확인일", "수집일", "수집날짜", "수집 날짜", "날짜", "date"],
  /** --category 로 고를 때 보는 큰 분류 (예: "흉터 치료") */
  category: ["구분", "카테고리", "category"],
};

/** 공백, 괄호 안 설명("(원)"), 대소문자를 무시하고 비교 */
const normHead = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, "").replace(/\s+/g, "");

export function mapHeaders(head: string[]): Record<string, number> {
  const idx: Record<string, number> = {};
  head.forEach((h, i) => {
    const n = normHead(h);
    for (const [key, names] of Object.entries(HEADERS)) {
      if (idx[key] === undefined && names.some((x) => normHead(x) === n)) idx[key] = i;
    }
  });
  return idx;
}

/* ───────── 값 바꾸기 ───────── */

/** "115,000원", "11.5만", "11만 5천원" → 115000. 범위("59,000~99,000")나 글자는 null */
export function parsePrice(v: string): number | null {
  // "최저 50,000원~"(최저가 표기)은 그 최저가로 읽는다
  const s = v.replace(/\s+/g, "").replace(/^최저/, "").replace(/~$/, "").replace(/원$/, "");
  if (!s || /[~\-–]/.test(s.replace(/^-/, ""))) return null;
  const man = s.match(/^(\d+(?:\.\d+)?)만(?:(\d+)천)?$/);
  if (man) return Math.round(parseFloat(man[1]) * 10000 + (man[2] ? +man[2] * 1000 : 0));
  if (/^\d{1,3}(,\d{3})+$|^\d+(\.0+)?$/.test(s)) return Math.round(Number(s.replace(/,/g, "")));
  return null;
}

export function parseBool(v: string): boolean | null {
  const s = v.trim().toLowerCase();
  if (["true", "y", "yes", "o", "1", "예", "이벤트", "프로모션", "할인"].includes(s)) return true;
  if (["false", "n", "no", "x", "0", "아니오", "정가", "일반"].includes(s)) return false;
  return null;
}

/** 엑셀 날짜 숫자(46278), "2026-09-13", "2026.9.13", "2026/09", "2026-09" → "2026-09" */
export function parseMonth(v: string): string | null {
  const s = v.trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  const m = s.match(/^(20\d{2})\s*[-./년]\s*(\d{1,2})/);
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return `${m[1]}-${m[2].padStart(2, "0")}`;
}

const firstUrl = (v: string) => v.split(/\s+/).find((x) => /^https?:\/\//.test(x)) ?? "";

/* ───────── 시술 분류 ───────── */

/** 표준 시술 id 11개 (treatment 열에 id가 바로 적힌 경우 확인용) */
const TREATMENT_IDS: Record<string, true> = Object.fromEntries(
  ["tca_cross", "punch_excision", "rf", "subcision", "filler", "nonablative_laser", "laser_resurfacing", "tca_peel", "steroid_injection", "pdl", "pdl_steroid_5fu"].map((k) => [k, true]),
);
/** 여러 시술을 묶은 상품 표시 */
const BUNDLE = /[+:]|패키지|프로그램|세트/;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export type Classified =
  | { kind: "ok"; treatment: TreatmentId; bundle: boolean }
  | { kind: "review"; reason: string; candidates: TreatmentId[] }
  | { kind: "exclude" };

/**
 * demo가 true면 시연용으로 느슨하게 분류한다.
 *   - ambiguous 이름은 demo_guess의 시술로 친다
 *   - 여러 시술이 섞이거나 고르는 상품은 이름에서 가장 먼저 나온 시술로 친다
 */
export function makeClassifier(mapping: TreatmentMapping, rules: ImportRules, demo = false) {
  // 별칭 → id. 긴 별칭부터 맞춰 보고, 이미 맞은 자리 안에 든 짧은 별칭은 무시한다.
  const aliases: [string, TreatmentId][] = [];
  for (const [id, def] of Object.entries(mapping.treatments) as [TreatmentId, TreatmentMapping["treatments"][TreatmentId]][]) {
    for (const a of [def.name, ...def.aliases, ...(rules.extra_aliases[id] ?? [])]) aliases.push([squash(a), id]);
  }
  aliases.sort((a, b) => b[0].length - a[0].length);
  const decisions = new Map(Object.entries(rules.decisions).map(([k, v]) => [squash(k), v]));

  return function classify(raw: string): Classified {
    const s = squash(raw);
    const d = decisions.get(s);
    if (d === "exclude") return { kind: "exclude" };
    if (d) return { kind: "ok", treatment: d, bundle: false };

    const amb = rules.ambiguous.find((a) => s.includes(squash(a)));
    if (amb) {
      const guess = demo ? rules.demo_guess?.[amb] : undefined;
      if (guess) return { kind: "ok", treatment: guess, bundle: BUNDLE.test(raw) };
      return { kind: "review", reason: `기전 확인 필요: ${amb}`, candidates: [] };
    }

    const taken: [number, number][] = [];
    const first = new Map<TreatmentId, number>(); // 시술 id → 이름에서 처음 나온 위치
    for (const [a, id] of aliases) {
      let from = 0;
      for (let at = s.indexOf(a, from); at >= 0; at = s.indexOf(a, from)) {
        const end = at + a.length;
        if (!taken.some(([x, y]) => at >= x && end <= y)) {
          taken.push([at, end]);
          first.set(id, Math.min(first.get(id) ?? Infinity, at));
        }
        from = at + 1;
      }
    }
    const ids = [...first.keys()].sort((x, y) => first.get(x)! - first.get(y)!);
    if (demo && ids.length > 0) return { kind: "ok", treatment: ids[0], bundle: BUNDLE.test(raw) || ids.length > 1 };
    if (ids.length === 0) {
      const ex = rules.exclude.find((e) => s.includes(squash(e)));
      return { kind: "review", reason: ex ? `매핑표 밖 시술: ${ex}` : "매핑표에 없는 시술명", candidates: [] };
    }
    if (ids.length > 1) return { kind: "review", reason: "여러 매핑표 시술이 섞임", candidates: ids };
    if (/\bor\b|또는/i.test(raw)) return { kind: "review", reason: "여러 시술 중 선택하는 상품", candidates: ids };
    const bundle = BUNDLE.test(raw);
    return { kind: "ok", treatment: ids[0], bundle };
  };
}

/** 가격 기준. 평균에는 "1회"만 들어간다 (recommend/price.ts) */
export function unitOf(explicit: string, sessions: string, raw: string, bundle: boolean): string {
  if (explicit.trim()) return explicit.trim();
  if (bundle) return "묶음 상품";
  const cc = raw.match(/(\d+(?:\.\d+)?)\s*cc/i);
  if (cc) return `${cc[1]}cc`;
  const n = sessions.trim().match(/^\d+/)?.[0];
  if (!n) return "횟수 미확인";
  return n === "1" ? "1회" : `${n}회 패키지`;
}

/* ───────── 변환 ───────── */

export interface ImportOptions {
  region?: string;
  month?: string;
  /**
   * 시연용으로 느슨하게 변환한다 (정확도보다 평균가가 나오는 것이 우선).
   *   - N회 패키지는 N으로 나눠 1회 가격으로, 묶음·용량·횟수 미확인 상품도 1회로 친다
   *   - 정가 없이 이벤트가만 있으면 그 가격을 정가로도 넣는다
   */
  demo?: boolean;
  /** 구분 열에 이 글자가 든 행만 쓴다 (예: "흉터"). 구분 열이 없는 파일에는 적용하지 않는다 */
  category?: string;
}

/** --demo: 1회 가격이 이보다 비싸면 시연용 평균에서 뺀다 (여러 기기를 묶은 최고비용 등) */
export const DEMO_MAX_PRICE = 2_000_000;

/** 글자 안의 "N회" 중 가장 큰 N (예: "재생크림 포함 6회" → 6, "포텐자 3회 + 아쿠아필 3회 + 리투오 1회" → 3) */
const maxSessions = (s: string) => Math.max(0, ...[...s.matchAll(/(\d+)\s*회/g)].map((m) => Number(m[1])));

/**
 * --demo: 가격 기준을 1회로 맞춘다. N회 패키지면 [나눈 가격, "1회"].
 * 회수는 단위 → 시술 횟수 열 → 시술명 순서로 찾는다.
 */
export function demoUnit(price: number, unit: string, sessions: string, raw = ""): [number, string] {
  const n = maxSessions(unit) || Number(sessions.trim().match(/^\d+/)?.[0] ?? 0) || maxSessions(raw) || 1;
  const per = n > 1 ? Math.round(price / n / 1000) * 1000 : price;
  return [Math.max(per, 1000), "1회"];
}

export function importTable(table: Table, file: string, classify: ReturnType<typeof makeClassifier>, opts: ImportOptions = {}): ImportResult {
  const res: ImportResult = { entries: [], review: [], region_only: {}, vat: {} };
  const [head, ...rows] = table;
  if (!head) return res;
  const col = mapHeaders(head);
  const get = (r: string[], k: string) => (col[k] !== undefined ? (r[col[k]] ?? "").trim() : "");

  const missing = ["clinic", "treatment_raw"].filter((k) => col[k] === undefined);
  if (col.price === undefined && col.price_text === undefined && col.regular === undefined && col.promo === undefined) missing.push("price(또는 일반가·이벤트가)");
  if (missing.length) throw new Error(`${file}: 머리글에서 ${missing.join(", ")} 열을 찾지 못했습니다. 머리글: ${head.join(" | ")}`);

  rows.forEach((r, i) => {
    const rowNo = i + 2; // 엑셀에서 보이는 행 번호 (머리글이 1행)
    const clinic = get(r, "clinic");
    const raw = get(r, "treatment_raw");
    const review = (price: string, reason: string, candidates: TreatmentId[] = []) =>
      res.review.push({ file, row: rowNo, clinic, treatment_raw: raw, price, reason, candidates: candidates.join(" ") });

    // 한 행에서 나오는 가격들: [가격 글자, 이벤트 여부]
    if (opts.category && col.category !== undefined && !get(r, "category").includes(opts.category)) return;

    // 이벤트 여부 열이 아예 없는 파일은 정가로 본다
    const promoOf = () => (col.is_promotion === undefined ? false : parseBool(get(r, "is_promotion")));
    const prices: [string, boolean | null][] = [];
    if (get(r, "regular")) prices.push([get(r, "regular"), false]);
    if (get(r, "promo")) prices.push([get(r, "promo"), true]);
    const single = get(r, "price") || get(r, "price_text");
    if (single) prices.push([single, promoOf()]);
    const shown = prices.map((p) => p[0]).join(" / ");

    if (!clinic || !raw) return review(shown, "병원명 또는 시술명 없음");
    if (prices.length === 0) return review("", "가격 없음");

    const region = get(r, "region") || opts.region || "";
    const month = parseMonth(get(r, "date")) ?? opts.month ?? null;
    const source = firstUrl(get(r, "source"));
    if (!region) return review(shown, "지역 없음 (--region으로 정할 수 있음)");
    if (!month) return review(shown, "확인 날짜 없음 (--month 2026-11 처럼 정할 수 있음)");
    if (!source) return review(shown, "출처 URL 없음");

    // 이 칸에 id가 바로 적혀 있으면 그대로 쓰되, 표준 id가 아니면 분류기로 넘긴다
    const given = get(r, "treatment");
    const c: Classified = Object.hasOwn(TREATMENT_IDS, given)
      ? { kind: "ok", treatment: given as TreatmentId, bundle: BUNDLE.test(raw) }
      : classify(raw);
    if (c.kind === "exclude") return;
    if (c.kind === "review") return review(shown, c.reason, c.candidates);

    // --demo: 정가가 없고 이벤트가만 있으면 그 가격을 정가로도 넣는다
    if (opts.demo && prices.length > 0 && prices.every(([, promo]) => promo === true)) prices.push([prices[0][0], false]);

    for (const [p, promo] of prices) {
      const price = parsePrice(p);
      if (price === null || price <= 0) { review(p, "가격을 숫자로 읽지 못함"); continue; }
      if (promo === null) { review(p, "이벤트가인지 정가인지 모름 (is_promotion)"); continue; }
      if (!(REGIONS as readonly string[]).includes(region)) {
        res.region_only[region] = (res.region_only[region] ?? 0) + 1;
        review(p, `계약 지역 목록에 없는 지역: ${region}`, [c.treatment]);
        continue;
      }
      const vat = get(r, "vat") || "미확인";
      res.vat[vat] = (res.vat[vat] ?? 0) + 1;
      const strictUnit = unitOf(get(r, "price_unit"), get(r, "sessions"), raw, c.bundle);
      const [finalPrice, finalUnit] = opts.demo ? demoUnit(price, get(r, "price_unit"), get(r, "sessions"), raw) : [price, strictUnit];
      if (opts.demo && finalPrice > DEMO_MAX_PRICE) { review(p, `시연용 상한(${DEMO_MAX_PRICE.toLocaleString("ko-KR")}원) 초과`, [c.treatment]); continue; }
      res.entries.push({
        region: region as Region,
        clinic,
        treatment_raw: raw,
        treatment: c.treatment,
        price: finalPrice,
        price_unit: finalUnit,
        is_promotion: promo,
        collected_month: month,
        source,
      });
    }
  });
  return res;
}

/** 같은 병원·시술명·가격·단위·이벤트 여부가 같은 줄은 하나만 남긴다 */
export function dedupe(entries: PriceEntry[]): PriceEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const k = [e.region, e.clinic, e.treatment_raw, e.price, e.price_unit, e.is_promotion, e.collected_month].join("|");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const csvCell = (v: string | number) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export function reviewCsv(rows: ReviewRow[]): string {
  const head = ["file", "row", "clinic", "treatment_raw", "price", "reason", "candidates", "decision"];
  return "\uFEFF" + [head.join(","), ...rows.map((r) => [r.file, r.row, r.clinic, r.treatment_raw, r.price, r.reason, r.candidates, ""].map(csvCell).join(","))].join("\r\n") + "\r\n";
}

/** 지역 × 시술별로 평균가가 나오는지 (엔진과 같은 규칙) */
export function coverage(entries: PriceEntry[], mapping: TreatmentMapping): string {
  const regions = [...new Set(entries.map((e) => e.region))];
  const ids = Object.keys(mapping.treatments) as TreatmentId[];
  const lines = [`시술 ${" ".repeat(16)}${regions.map((r) => r.padEnd(8)).join("")}`];
  for (const id of ids) {
    const cells = regions.map((r) => {
      const s = priceStat(entries, r, id);
      return (s.status === "ok" ? `평균 ${s.n_clinics}곳` : s.status === "insufficient" ? `부족 ${s.n_clinics}곳` : "없음").padEnd(8);
    });
    lines.push(`${mapping.treatments[id].name.padEnd(20)}${cells.join("")}`);
  }
  return lines.join("\n");
}

/* ───────── 명령줄 ───────── */

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const demo = args.includes("--demo");
  // --region·--month·--category 는 그 뒤에 나오는 파일들에 적용된다 (파일마다 지역이 다를 때)
  const files: { path: string; opts: ImportOptions }[] = [];
  const cur: ImportOptions = { demo };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--demo") continue;
    if (a === "--region") cur.region = args[++i];
    else if (a === "--month") cur.month = args[++i];
    else if (a === "--category") cur.category = args[++i];
    else if (a === "--out" || a === "--review") i++;
    else files.push({ path: a, opts: { ...cur } });
  }
  if (files.length === 0) {
    console.log("사용법: node data/import-prices.ts [--region 인천] 파일.xlsx [--region 용인 --category 흉터] 파일.csv [--demo] [--out data/prices.json]");
    process.exit(1);
  }

  const read = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));
  const mapping: TreatmentMapping = read("contract/data/treatments.json");
  const rules: ImportRules = read("data/import-rules.json");
  const classify = makeClassifier(mapping, rules, demo);
  if (demo) console.log("※ 시연용(--demo) 변환: 패키지는 나눠서, 묶음·이벤트가도 평균에 넣습니다. 실제 평균가가 아닙니다.\n");
  const out = flag("--out") ?? join(root, "data", "prices.json");
  const reviewOut = flag("--review") ?? join(root, "outputs", "price_review.csv");

  const all: ImportResult = { entries: [], review: [], region_only: {}, vat: {} };
  for (const { path: f, opts } of files) {
    const r = importTable(readTable(f), basename(f), classify, opts);
    all.entries.push(...r.entries);
    all.review.push(...r.review);
    for (const [k, v] of Object.entries(r.region_only)) all.region_only[k] = (all.region_only[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.vat)) all.vat[k] = (all.vat[k] ?? 0) + v;
    console.log(`${basename(f)}: 가격 ${r.entries.length}개, 확인 필요 ${r.review.length}개`);
  }

  const entries = dedupe(all.entries);
  const file: PriceFile = { updated: new Date().toISOString().slice(0, 10), entries };
  const errors = checkPrices(file);
  if (errors.length) {
    console.error("계약 검사 실패 (변환기 버그일 수 있음):", errors.slice(0, 5));
    process.exit(1);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(file, null, 2) + "\n");
  mkdirSync(dirname(reviewOut), { recursive: true });
  writeFileSync(reviewOut, reviewCsv(all.review));

  const reasons: Record<string, number> = {};
  for (const r of all.review) {
    const k = r.reason.replace(/:.*$/, "");
    reasons[k] = (reasons[k] ?? 0) + 1;
  }
  console.log(`\n저장: ${out} (가격 ${entries.length}개, 중복 ${all.entries.length - entries.length}개 제거)`);
  console.log(`확인 필요: ${reviewOut} (${all.review.length}개)`);
  for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
  for (const [k, v] of Object.entries(all.region_only)) console.log(`  └ 지역(${k})만 계약에 없어서 빠진 가격: ${v}개. types.ts의 Region에 추가하면 들어갑니다`);
  if (Object.keys(all.vat).length > 1) console.log(`VAT 표기가 섞여 있습니다: ${JSON.stringify(all.vat)} (평균은 표기 그대로 냅니다)`);
  if (entries.length) console.log(`\n${coverage(entries, mapping)}`);
}
