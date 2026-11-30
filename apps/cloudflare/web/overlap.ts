/**
 * 겹쳐 잡힌 후보 정리.
 *
 * 1단계는 겹친 상자를 "같은 유형끼리만" 정리한다. 그런데 화면과 추천은 1단계 유형을 쓰지 않고
 * 2단계가 다시 분류한 유형을 쓰므로, 같은 자리를 유형만 달리해 두 번 잡은 상자가 그대로 남는다.
 * 여기서는 유형과 관계없이 많이 겹치는(IoU > OVERLAP_IOU) 상자 중 탐지 신뢰도가 높은 것만 남긴다.
 *
 * 작은 후보들을 감싸는 큰 상자는 지우지 않는다. 롤링 흉터는 실제로 넓은 상자로 잡히는 경우가 많아,
 * 지우면 검증 사진 200장에서 롤링 재현율이 0.825 → 0.772 로 떨어졌다 (docs/overlap.md).
 *
 * 원본에서 가져온 source/inference 와 계약(InferenceResult)의 모양은 바꾸지 않는다.
 */
import type { InferenceResult } from '../source/contract/types.ts';
import { summarize } from '../source/inference/core.ts';

/** 이 값보다 많이 겹치면 같은 후보로 본다 */
export const OVERLAP_IOU = 0.5;

type Box = readonly number[];

const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);

export function boxIou(a: Box, b: Box): number {
  const inter = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const union = area(a) + area(b) - inter;
  return union > 0 ? inter / union : 0;
}

/** 겹친 후보를 정리하고 summary 를 다시 계산한다. 받은 결과는 고치지 않고, 남은 후보의 순서는 유지한다. */
export function mergeOverlaps(result: InferenceResult, iou: number = OVERLAP_IOU): InferenceResult {
  const { lesions } = result;
  if (lesions.length < 2) return result;
  // 신뢰도 높은 순으로 보면서, 이미 남기기로 한 상자와 많이 겹치면 지운다.
  const order = lesions.map((_, i) => i).sort((a, b) => lesions[b].det_conf - lesions[a].det_conf || a - b);
  const kept: number[] = [];
  for (const i of order) {
    if (!kept.some((k) => boxIou(lesions[k].box, lesions[i].box) > iou)) kept.push(i);
  }
  if (kept.length === lesions.length) return result;
  const keep = new Set(kept);
  const rest = lesions.filter((_, i) => keep.has(i));
  return { ...result, lesions: rest, summary: summarize(rest) };
}
