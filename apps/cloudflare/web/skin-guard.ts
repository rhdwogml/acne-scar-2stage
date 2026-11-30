/**
 * 피부가 아닌 사진 차단 (피부색 검사).
 *
 * 1단계 탐지 모델은 검은 화면이나 풍경 사진에서도 "사진 전체를 덮는 상자"를 낼 때가 있고,
 * 2단계가 그 상자를 Boxcar·Ice pick 등으로 분류해 흉터 결과가 나온다. 이를 두 번 걸러 낸다.
 *
 *   ① 추론 전: 사진 전체에서 피부색 화소 비율이 MIN_IMAGE_SKIN 미만이면 분석하지 않는다.
 *   ② 추론 후: 사진의 절반 이상을 덮는 큰 상자인데 그 주변 피부색 비율이 MIN_LARGE_BOX_SKIN 미만이면 지운다.
 *              지운 뒤 남은 후보가 없으면 "흉터 없음"이 아니라 "피부가 충분히 보이지 않음"으로 알린다.
 *
 * 기준값은 실제 흉터 사진 311장(scar_final valid+test)과 피부가 아닌 사진 43장으로 재서 정했다.
 * 측정값과 한계는 docs/skin-guard.md 에 있다. 색만 보므로 모래·노을·나무처럼 살색에 가까운 사진은 통과할 수 있다.
 *
 * 사진은 이 검사에서도 기기 밖으로 나가지 않는다. 계약(InferenceResult)의 모양은 바꾸지 않는다.
 */
import type { InferenceResult } from '../source/contract/types.ts';
import { summarize } from '../source/inference/core.ts';

/** 피부색으로 보는 범위 (YCbCr, BT.601 전체 범위). 어두운 화소는 색이 불안정해 제외한다. */
export const SKIN_RULE = { cbMin: 70, cbMax: 130, crMin: 131, crMax: 190, yMin: 35 } as const;
/** ① 사진 전체 피부색 비율의 하한. 실제 사진 311장의 최솟값은 0.206 이었다. */
export const MIN_IMAGE_SKIN = 0.1;
/** ② 큰 상자로 보는 기준: 상자 넓이 ÷ 사진 넓이 */
export const LARGE_BOX_AREA = 0.5;
/** ② 큰 상자 주변 피부색 비율의 하한 */
export const MIN_LARGE_BOX_SKIN = 0.3;
/** 검사용으로 줄인 사진의 긴 변 길이(화소) */
export const GUARD_MAX_SIDE = 256;

export const NOT_SKIN_MESSAGE = '사진에서 피부가 충분히 보이지 않습니다. 흉터 부위의 피부가 화면에 크게 나오도록 밝은 곳에서 다시 촬영해 주세요.';

/** 피부가 아닌 사진으로 판단했을 때 던진다. 화면은 message 를 그대로 보여 준다. */
export class NotSkinError extends Error {
  constructor(message: string = NOT_SKIN_MESSAGE) {
    super(message);
    this.name = 'NotSkinError';
  }
}

export interface SkinMask {
  /** 화소마다 1(피부색) 또는 0 */
  data: Uint8Array;
  width: number;
  height: number;
  /** 사진 전체의 피부색 화소 비율 0~1 */
  ratio: number;
}

export function isSkinColor(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < SKIN_RULE.yMin) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  if (cb < SKIN_RULE.cbMin || cb > SKIN_RULE.cbMax) return false;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cr >= SKIN_RULE.crMin && cr <= SKIN_RULE.crMax;
}

/** RGBA 화소 배열에서 피부색 마스크를 만든다. */
export function buildSkinMask(rgba: ArrayLike<number>, width: number, height: number): SkinMask {
  const n = width * height;
  const data = new Uint8Array(n);
  let count = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (isSkinColor(rgba[p], rgba[p + 1], rgba[p + 2])) {
      data[i] = 1;
      count++;
    }
  }
  return { data, width, height, ratio: n ? count / n : 0 };
}

/**
 * 상자 주변(상자를 가운데 두고 가로·세로 2배로 넓힌 창)의 피부색 비율.
 * box 는 원본 사진 좌표 [x1, y1, x2, y2], imageSize 는 원본 [가로, 세로].
 */
export function skinRatioAround(mask: SkinMask, box: readonly number[], imageSize: readonly number[]): number {
  const sx = mask.width / imageSize[0];
  const sy = mask.height / imageSize[1];
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  const x1 = Math.max(0, Math.floor((cx - w) * sx));
  const y1 = Math.max(0, Math.floor((cy - h) * sy));
  const x2 = Math.min(mask.width, Math.ceil((cx + w) * sx));
  const y2 = Math.min(mask.height, Math.ceil((cy + h) * sy));
  if (x2 <= x1 || y2 <= y1) return 0;
  let count = 0;
  for (let y = y1; y < y2; y++) {
    const row = y * mask.width;
    for (let x = x1; x < x2; x++) count += mask.data[row + x];
  }
  return count / ((x2 - x1) * (y2 - y1));
}

/** ① 사진 전체에 피부색이 거의 없으면 NotSkinError 를 던진다. */
export function assertSkinPhoto(mask: SkinMask): void {
  if (mask.ratio < MIN_IMAGE_SKIN) throw new NotSkinError();
}

/**
 * ② 피부색이 부족한 큰 상자를 지우고 summary 를 다시 계산한다. 받은 결과는 고치지 않는다.
 * 지운 탓에 후보가 하나도 남지 않으면 NotSkinError 를 던진다.
 */
export function dropNonSkinLesions(result: InferenceResult, mask: SkinMask): InferenceResult {
  const [width, height] = result.image_size;
  const imageArea = width * height;
  if (!imageArea) return result;
  const lesions = result.lesions.filter((lesion) => {
    const [x1, y1, x2, y2] = lesion.box;
    const area = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    if (area / imageArea < LARGE_BOX_AREA) return true;
    return skinRatioAround(mask, lesion.box, result.image_size) >= MIN_LARGE_BOX_SKIN;
  });
  if (lesions.length === result.lesions.length) return result;
  if (!lesions.length) throw new NotSkinError();
  return { ...result, lesions, summary: summarize(lesions) };
}

/**
 * 사진을 작게 줄여 피부색 마스크를 만든다 (브라우저 전용).
 * 방향은 추론 코드와 같게 EXIF 회전을 반영한다. 사진을 읽지 못하면 null 을 돌려주고,
 * 그때는 검사를 건너뛴다(사진 오류 안내는 추론 쪽이 한다).
 */
export async function readSkinMask(file: Blob): Promise<SkinMask | null> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, GUARD_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    return buildSkinMask(context.getImageData(0, 0, width, height).data, width, height);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
