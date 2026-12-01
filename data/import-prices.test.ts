/**
 * 가격 변환기 테스트
 *
 *   node --test "data/*.test.ts"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

import type { TreatmentMapping } from "../contract/types.ts";
import { checkPrices } from "../contract/check.ts";
import { dedupe, demoUnit, importTable, makeClassifier, mapHeaders, parseBool, parseMonth, parsePrice, reviewCsv, unitOf, type ImportRules } from "./import-prices.ts";
import { parseCsv, parseXlsx } from "./table.ts";

const here = dirname(fileURLToPath(import.meta.url));
const mapping: TreatmentMapping = JSON.parse(readFileSync(join(here, "..", "contract", "data", "treatments.json"), "utf8"));
const rules: ImportRules = JSON.parse(readFileSync(join(here, "import-rules.json"), "utf8"));
const classify = makeClassifier(mapping, rules);

/** LLM 수집 프롬프트가 내는 CSV 모양 (예시 병원·가격은 지어낸 값) */
const PROMPT_CSV =
  "\uFEFFregion,clinic,treatment_raw,treatment,price,price_unit,is_promotion,vat,condition,source,checked_date,note\r\n" +
  "천안,예시피부과 천안점,TCA 크로스,tca_cross,100000,1회,false,별도,,https://example.com/price,2026-11-28,\r\n" +
  "천안,예시피부과 천안점,TCA 크로스 첫방문 이벤트,tca_cross,69000,1회,true,별도,,https://example.com/event,2026-11-28,\r\n";

/* ── 값 읽기 ── */

test("가격 읽기: 여러 표기, 범위와 글자는 null", () => {
  assert.equal(parsePrice("115,000원"), 115000);
  assert.equal(parsePrice("115000"), 115000);
  assert.equal(parsePrice(" 11.5만 "), 115000);
  assert.equal(parsePrice("11만 5천원"), 115000);
  assert.equal(parsePrice("59,000~99,000"), null);
  assert.equal(parsePrice("상담 후 결정"), null);
});

test("날짜 읽기: 엑셀 날짜 숫자와 여러 표기 → YYYY-MM", () => {
  assert.equal(parseMonth("46278"), "2026-09");
  assert.equal(parseMonth("2026-11-28"), "2026-11");
  assert.equal(parseMonth("2026.9.3"), "2026-09");
  assert.equal(parseMonth("2026년 11월"), "2026-11");
  assert.equal(parseMonth("2026-13"), null);
  assert.equal(parseMonth(""), null);
});

test("참거짓 읽기", () => {
  assert.equal(parseBool("TRUE"), true);
  assert.equal(parseBool("이벤트"), true);
  assert.equal(parseBool("false"), false);
  assert.equal(parseBool("?"), null);
});

test("머리글: 인천 수집표와 LLM 프롬프트 CSV 둘 다 알아본다", () => {
  const inc = mapHeaders(["병원명·지점", "시술명·구성", "시술 횟수", "일반가 (원)", "이벤트가 (원)", "VAT", "조건·추가비용", "출처", "확인일", "비고"]);
  assert.deepEqual([inc.clinic, inc.treatment_raw, inc.sessions, inc.regular, inc.promo, inc.vat, inc.source, inc.date], [0, 1, 2, 3, 4, 5, 7, 8]);
  const tpl = mapHeaders(parseCsv(PROMPT_CSV)[0]);
  assert.deepEqual([tpl.region, tpl.clinic, tpl.treatment, tpl.price, tpl.is_promotion, tpl.date], [0, 1, 3, 4, 6, 10]);
});

/* ── 시술 분류 ── */

test("분류: 별칭으로 표준 시술 id", () => {
  assert.deepEqual(classify("TCA 크로스"), { kind: "ok", treatment: "tca_cross", bundle: false });
  assert.deepEqual(classify("포텐자 스킨"), { kind: "ok", treatment: "rf", bundle: false });
  assert.deepEqual(classify("프락셀 (얼굴)"), { kind: "ok", treatment: "nonablative_laser", bundle: false });
});

test("분류: 긴 별칭이 먼저 (CO2프락셀은 비박피성이 아니라 레이저 리서페이싱)", () => {
  assert.deepEqual(classify("CO2프락셀 (공식 비급여 범위)"), { kind: "ok", treatment: "laser_resurfacing", bundle: false });
});

test("분류: 묶음 상품은 bundle 표시", () => {
  assert.deepEqual(classify("포텐자 스킨 + 모델링"), { kind: "ok", treatment: "rf", bundle: true });
});

test("분류: 기전이 애매한 이름, 섞인 상품, 매핑표 밖은 확인 필요", () => {
  for (const raw of ["피코프락셀", "포토나 프락셀 (나비존)", "손주사/에어서브시전", "큐어젯"]) {
    const c = classify(raw);
    assert.equal(c.kind, "review", raw);
    assert.match((c as { reason: string }).reason, /기전 확인/, raw);
  }
  assert.match((classify("포텐자 + 쥬베룩 or 엑소좀") as { reason: string }).reason, /섞임/);
  assert.match((classify("레가또 or 프락셀") as { reason: string }).reason, /선택/);
  assert.match((classify("리쥬란S 1cc") as { reason: string }).reason, /매핑표 밖 시술: 리쥬란/);
  assert.match((classify("블루라이트 관리") as { reason: string }).reason, /매핑표에 없는/);
});

test("분류: decisions에 적으면 그대로 따른다 (공백 무시)", () => {
  const c = makeClassifier(mapping, { ...rules, decisions: { "피코 프락셀": "nonablative_laser", 큐어젯: "exclude" } });
  assert.deepEqual(c("피코프락셀"), { kind: "ok", treatment: "nonablative_laser", bundle: false });
  assert.deepEqual(c("큐어젯"), { kind: "exclude" });
});

test("가격 기준: 1회만 평균 대상, 나머지는 정확히 적는다", () => {
  assert.equal(unitOf("", "1", "포텐자", false), "1회");
  assert.equal(unitOf("", "3", "포텐자", false), "3회 패키지");
  assert.equal(unitOf("", "", "포텐자", false), "횟수 미확인");
  assert.equal(unitOf("", "1", "쥬베룩 1cc", false), "1cc");
  assert.equal(unitOf("", "1", "포텐자 + LED", true), "묶음 상품");
  assert.equal(unitOf("1회", "3", "포텐자 + LED", true), "1회", "price_unit 열이 있으면 그대로");
});

/* ── 표 변환 ── */

const INC_HEAD = ["병원명·지점", "시술명·구성", "시술 횟수", "일반가 (원)", "이벤트가 (원)", "VAT", "조건·추가비용", "출처", "확인일", "비고"];
const incRow = (clinic: string, name: string, n: string, reg: string, promo: string, url = "https://a.example/price") =>
  [clinic, name, n, reg, promo, "별도", "", `${url}\nhttps://b.example`, "46278", ""];

test("인천형 표: 일반가·이벤트가 두 칸이 가격 두 개가 된다", () => {
  const r = importTable([INC_HEAD, incRow("A의원", "포텐자 스킨", "1", "290000", "250000")], "t.xlsx", classify, { region: "천안" });
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries.map((e) => [e.price, e.is_promotion, e.price_unit, e.collected_month, e.source]), [
    [290000, false, "1회", "2026-09", "https://a.example/price"],
    [250000, true, "1회", "2026-09", "https://a.example/price"],
  ]);
  assert.deepEqual(checkPrices({ updated: "2026-11-28", entries: r.entries }), []);
});

test("계약 지역 목록에 없는 지역은 확인 필요로 보내고 따로 센다", () => {
  const r = importTable([INC_HEAD, incRow("A의원", "포텐자 스킨", "1", "290000", "")], "t.xlsx", classify, { region: "부산" });
  assert.equal(r.entries.length, 0);
  assert.equal(r.region_only["부산"], 1);
  assert.match(r.review[0].reason, /계약 지역 목록에 없는 지역: 부산/);
  assert.equal(r.review[0].candidates, "rf");
});

test("빠진 값은 이유와 함께 확인 필요로 (엑셀 행 번호 포함)", () => {
  const rows = [
    INC_HEAD,
    incRow("A의원", "포텐자 스킨", "1", "290000", "", ""),
    incRow("", "포텐자 스킨", "1", "290000", ""),
    incRow("A의원", "포텐자 스킨", "1", "상담 후 결정", ""),
  ];
  rows[1][7] = "";
  const r = importTable(rows, "t.xlsx", classify, { region: "천안" });
  assert.deepEqual(r.review.map((x) => [x.row, x.reason]), [
    [2, "출처 URL 없음"],
    [3, "병원명 또는 시술명 없음"],
    [4, "가격을 숫자로 읽지 못함"],
  ]);
});

test("지역·날짜가 없으면 옵션으로 채울 수 있다", () => {
  const rows = [INC_HEAD, incRow("A의원", "포텐자 스킨", "1", "290000", "")];
  rows[1][8] = "";
  assert.match(importTable(rows, "t", classify).review[0].reason, /지역 없음/);
  assert.match(importTable(rows, "t", classify, { region: "천안" }).review[0].reason, /날짜 없음/);
  assert.equal(importTable(rows, "t", classify, { region: "천안", month: "2026-11" }).entries[0].collected_month, "2026-11");
});

test("필수 열이 없으면 머리글을 보여 주며 멈춘다", () => {
  assert.throws(() => importTable([["이름", "값"], ["a", "1"]], "bad.csv", classify), /bad\.csv: 머리글에서 clinic, treatment_raw/);
});

test("LLM 프롬프트 CSV: 그대로 넣으면 계약 검사를 통과한다", () => {
  const r = importTable(parseCsv(PROMPT_CSV), "prompt.csv", classify);
  assert.equal(r.review.length, 0);
  assert.deepEqual(r.entries.map((e) => [e.treatment, e.price, e.is_promotion]), [["tca_cross", 100000, false], ["tca_cross", 69000, true]]);
  assert.deepEqual(checkPrices({ updated: "2026-11-28", entries: r.entries }), []);
});

test("treatment 열에 표준 id가 있으면 그것을 쓰고, 아니면 시술명으로 분류", () => {
  const head = ["region", "clinic", "treatment_raw", "treatment", "price", "is_promotion", "source", "checked_date"];
  const r = importTable([head, ["천안", "A", "흉터 크로스 시술", "tca_cross", "1", "false", "https://x", "2026-11-01"], ["천안", "B", "포텐자", "모름", "2", "false", "https://x", "2026-11-01"]], "t", classify);
  assert.deepEqual(r.entries.map((e) => e.treatment), ["tca_cross", "rf"]);
});

test("중복 제거, 확인 필요 CSV는 엑셀용 BOM", () => {
  const r = importTable([INC_HEAD, incRow("A", "포텐자", "1", "1000", ""), incRow("A", "포텐자", "1", "1000", "")], "t", classify, { region: "천안" });
  assert.equal(dedupe(r.entries).length, 1);
  const csv = reviewCsv([{ file: "f", row: 2, clinic: "A, B", treatment_raw: '그 "시술"', price: "1", reason: "r", candidates: "" }]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /"A, B","그 ""시술"""/);
});

/* ── 파일 읽기 ── */

test("CSV: 따옴표 안 쉼표·줄바꿈, BOM, 빈 줄", () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","줄\n바꿈"\r\n\r\n"따옴표 ""안""",2\n'), [["a", "b"], ["x, y", "줄\n바꿈"], ['따옴표 "안"', "2"]]);
});

/** 테스트용 최소 xlsx (zip) 만들기 */
function makeXlsx(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8"), data = deflateRawSync(raw), nm = Buffer.from(name, "utf8"), crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, data); centrals.push(ch, nm);
    off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("엑셀: 공유 문자열, 숫자, 빈 칸, 서식 섞인 글자, 특수문자", () => {
  const xlsx = makeXlsx({
    "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="시술 가격" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": '<sst><si><t>병원명·지점</t></si><si><t>일반가 (원)</t></si><si><r><t>A</t></r><r><t xml:space="preserve">&amp;B 의원</t></r></si></sst>',
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>290000</v></c></row><row r="3"><c r="B3" t="inlineStr"><is><t>인라인</t></is></c></row></sheetData></worksheet>',
  });
  assert.deepEqual(parseXlsx(xlsx), [["병원명·지점", "", "일반가 (원)"], ["A&B 의원", "", "290000"], ["", "인라인"]]);
});

/* ── 시연용 --demo ── */

test("demo 분류: 애매한 이름은 대략값, 섞인 상품은 먼저 나온 시술", () => {
  const d = makeClassifier(mapping, rules, true);
  assert.deepEqual(d("피코프락셀"), { kind: "ok", treatment: "nonablative_laser", bundle: false });
  assert.deepEqual(d("포토나 프락셀 (나비존)"), { kind: "ok", treatment: "laser_resurfacing", bundle: false });
  assert.deepEqual(d("큐어젯"), { kind: "ok", treatment: "subcision", bundle: false });
  assert.deepEqual(d("포텐자 + 쥬베룩 or 엑소좀"), { kind: "ok", treatment: "rf", bundle: true });
  assert.deepEqual(d("쥬베룩 1cc + 서브시전"), { kind: "ok", treatment: "filler", bundle: true });
  assert.equal(d("리쥬란S 1cc").kind, "review", "매핑표 밖은 demo에서도 뺀다");
  assert.equal(classify("피코프락셀").kind, "review", "기본(엄격) 분류는 그대로");
});

test("demo 가격 기준: N회 패키지는 나눠서 1회, 나머지도 1회", () => {
  assert.deepEqual(demoUnit(900000, "", "3"), [300000, "1회"]);
  assert.deepEqual(demoUnit(1990000, "", "3"), [663000, "1회"], "천 원 단위 반올림");
  assert.deepEqual(demoUnit(700000, "3회 패키지", ""), [233000, "1회"]);
  assert.deepEqual(demoUnit(120000, "", ""), [120000, "1회"]);
});

test("demo 변환: 이벤트가만 있으면 정가로도 넣고, 패키지는 나눈다", () => {
  const d = makeClassifier(mapping, rules, true);
  const rows = [INC_HEAD, incRow("A", "피코프락셀", "3", "", "300000"), incRow("B", "포텐자 + LED", "1", "200000", "150000")];
  const r = importTable(rows, "t", d, { region: "인천", demo: true });
  assert.deepEqual(r.entries.map((e) => [e.clinic, e.treatment, e.price, e.price_unit, e.is_promotion]), [
    ["A", "nonablative_laser", 100000, "1회", true],
    ["A", "nonablative_laser", 100000, "1회", false],
    ["B", "rf", 200000, "1회", false],
    ["B", "rf", 150000, "1회", true],
  ]);
  assert.deepEqual(checkPrices({ updated: "2026-11-29", entries: r.entries }), []);
});

/* ── 용인형 표 (가격이 글자로, 구분 열) ── */

const YI_HEAD = ["구분", "병원", "주소", "분류", "시술명", "단위", "가격(원)", "가격 표기", "최저가 여부", "비고", "병원 게시 최종 변경일", "출처 URL", "수집 날짜"];
const yiRow = (cat: string, clinic: string, name: string, unit: string, text: string) =>
  [cat, clinic, "주소", "", name, unit, "", text, "", "", "", "https://y.example/price", "2026-11-29"];

test("가격 읽기: 최저가 표기 '최저 50,000원~'", () => {
  assert.equal(parsePrice("최저 50,000원~"), 50000);
  assert.equal(parsePrice("무료"), null);
});

test("용인형 표: 가격 표기 열, 출처 URL·수집 날짜 열, 이벤트 여부 열 없음 → 정가", () => {
  const r = importTable([YI_HEAD, yiRow("흉터 치료", "A의원", "쥬베룩 볼륨", "1회", "최저 300,000원~")], "y.csv", classify, { region: "용인" });
  assert.deepEqual(r.entries.map((e) => [e.treatment, e.price, e.price_unit, e.is_promotion, e.collected_month, e.source]), [
    ["filler", 300000, "1회", false, "2026-11", "https://y.example/price"],
  ]);
});

test("--category: 구분 열에 그 글자가 든 행만 쓴다", () => {
  const rows = [YI_HEAD, yiRow("흉터 치료", "A", "부분흉터 TCA", "", "30,000원"), yiRow("기타", "A", "CO2 레이저 시술(점,검버섯)", "2mm", "최저 100원~")];
  const all = importTable(rows, "y.csv", makeClassifier(mapping, rules, true), { region: "용인", demo: true });
  const scar = importTable(rows, "y.csv", makeClassifier(mapping, rules, true), { region: "용인", demo: true, category: "흉터" });
  assert.equal(all.entries.filter((e) => !e.is_promotion).length, 2);
  assert.deepEqual(scar.entries.map((e) => [e.treatment, e.price]), [["tca_cross", 30000]]);
});

test("demo 분류: 이름만 '흉터 레이저'인 상품은 비박피성 레이저, 엄격 분류는 확인 필요", () => {
  const d = makeClassifier(mapping, rules, true);
  for (const raw of ["흉터레이저(일반흉터)", "여드름흉터복합레이저", "흉터 레이저", "부분흉터 멀티셀 1회"]) {
    assert.deepEqual(d(raw), { kind: "ok", treatment: "nonablative_laser", bundle: false }, raw);
    assert.equal(classify(raw).kind, "review", raw);
  }
  assert.equal(d("멀티셀+서브시전+TCA 1회").kind === "ok" && (d("멀티셀+서브시전+TCA 1회") as { treatment: string }).treatment, "subcision", "묶음은 그대로 서브시전");
});

test("demo 가격 기준: 회수가 단위 중간이나 시술명에 있어도 찾는다", () => {
  assert.deepEqual(demoUnit(1164700, "재생크림 포함 6회", ""), [194000, "1회"]);
  assert.deepEqual(demoUnit(3500000, "", "", "무통 포텐자 올킬 5회"), [700000, "1회"]);
  assert.deepEqual(demoUnit(2700000, "", "", "포텐자N팁 3회 + 아쿠아필 3회 + 리투오 1회"), [900000, "1회"]);
  assert.deepEqual(demoUnit(600000, "3회", "", "무통 포텐자 올킬 5회"), [200000, "1회"], "단위가 시술명보다 먼저");
});

test("demo: 1회 가격이 시연용 상한을 넘으면 평균에서 빼고 확인 필요로", () => {
  const d = makeClassifier(mapping, rules, true);
  const r = importTable([INC_HEAD, incRow("A", "포텐자 올인원", "1", "3500000", ""), incRow("B", "포텐자", "1", "200000", "")], "t", d, { region: "인천", demo: true });
  assert.deepEqual(r.entries.map((e) => [e.clinic, e.price]), [["B", 200000]]);
  assert.match(r.review[0].reason, /시연용 상한/);
});
