import treatmentMapping from "../source/contract/data/treatments.json";
import priceFile from "../source/data/prices.json";
import { createRecommender } from "../source/recommend/engine.ts";
import { REGIONS } from "../source/contract/types.ts";
import type {
  PriceEntry,
  PriceFile,
  Region,
  TreatmentId,
  TreatmentMapping,
} from "../source/contract/types.ts";

export type {
  ClassProbs,
  ExplainRequest,
  ExplainResponse,
  InferenceOptions,
  InferenceResult,
  Lesion,
  PriceEntry,
  PriceStat,
  Recommendation,
  RecommendationGroup,
  RecommendedTreatment,
  Region,
  ScarClass,
  ScarType,
  TreatmentId,
  TypeStat,
} from "../source/contract/types.ts";
export {
  DEFAULT_DELTA,
  DEFAULT_THETA,
  REGIONS,
  SCAR_CLASSES,
  SCAR_CLASS_KO,
} from "../source/contract/types.ts";

export const mapping = treatmentMapping as TreatmentMapping;
export const prices = priceFile as PriceFile;
export const recommend = createRecommender(mapping, prices.entries);
export const serviceRegions: readonly Region[] = REGIONS;

export const PRICE_PROVENANCE_LABEL = "저장소 시연용 가격";
export const priceProvenance = {
  label: PRICE_PROVENANCE_LABEL,
  notice: "원본 저장소의 --demo 변환 데이터입니다. 시술 분류 추정, 패키지 환산, 행사 가격의 정가 대입이 포함되어 실제 평균 시술가로 사용할 수 없습니다.",
  updated: prices.updated,
  documentation: "https://github.com/rhdwogml/acne-scar-2stage/blob/333186eb8c9b56c481037347f3e706c1cfdfdbe5/data/README.md",
} as const;

/** The same month and rows that the upstream priceStat function uses. */
export function priceEntriesFor(region: Region, treatment: TreatmentId): PriceEntry[] {
  const rows = prices.entries.filter((entry) => entry.region === region && entry.treatment === treatment);
  const month = rows.reduce((latest, entry) => entry.collected_month > latest ? entry.collected_month : latest, "");
  return rows.filter((entry) => entry.collected_month === month);
}
