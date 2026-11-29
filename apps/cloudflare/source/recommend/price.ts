/**
 * 지역 평균가 계산 (제안서 2.1.6 평균가 규칙)
 *
 *  - 평균가: 같은 지역 · 같은 시술의 정가(1회 기준) 평균. 프로모션은 평균에서 뺀다.
 *  - 한 병원에 정가가 여러 줄이면 그 병원 안에서 먼저 평균을 내고, 병원 하나를 1표로 센다.
 *  - 프로모션: 그 달 1회 기준 프로모션 중 최저가를 평균과 따로 낸다. 패키지·묶음·용량 단위 이벤트가는 1회 가격처럼 보이면 안 되므로 뺀다.
 *  - 표본 부족: 정가를 낸 병원이 3곳 미만이면 평균 대신 "표본 부족"과 가격 범위.
 *  - 기준 월: 여러 달 데이터가 섞여 있으면 가장 최근 달만 쓴다.
 */
import type { PriceEntry, PriceStat, Region, TreatmentId } from "../contract/types.ts";

export const MIN_CLINICS = 3;
export const REGULAR_UNIT = "1회";

export function priceStat(entries: readonly PriceEntry[], region: Region, treatment: TreatmentId): PriceStat {
  const rows = entries.filter((e) => e.region === region && e.treatment === treatment);
  if (rows.length === 0) {
    return { region, treatment, status: "no_data", average: null, n_clinics: 0, range: null, promotion_min: null, collected_month: null };
  }

  const month = rows.reduce((m, e) => (e.collected_month > m ? e.collected_month : m), rows[0].collected_month);
  const latest = rows.filter((e) => e.collected_month === month);

  const byClinic = new Map<string, number[]>();
  for (const e of latest) {
    if (e.is_promotion || e.price_unit !== REGULAR_UNIT) continue;
    const list = byClinic.get(e.clinic) ?? [];
    list.push(e.price);
    byClinic.set(e.clinic, list);
  }
  const clinicPrices = [...byClinic.values()].map((v) => Math.round(v.reduce((s, x) => s + x, 0) / v.length));
  const n = clinicPrices.length;

  const promos = latest.filter((e) => e.is_promotion && e.price_unit === REGULAR_UNIT).map((e) => e.price);

  return {
    region,
    treatment,
    status: n >= MIN_CLINICS ? "ok" : n > 0 ? "insufficient" : "no_data",
    average: n >= MIN_CLINICS ? Math.round(clinicPrices.reduce((s, x) => s + x, 0) / n) : null,
    n_clinics: n,
    range: n > 0 ? [Math.min(...clinicPrices), Math.max(...clinicPrices)] : null,
    promotion_min: promos.length ? Math.min(...promos) : null,
    collected_month: month,
  };
}
