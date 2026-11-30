// 실행: node --test web/skin-guard.test.mjs   (apps/cloudflare 폴더에서, Node 22.18 이상)
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MIN_IMAGE_SKIN,
  NotSkinError,
  assertSkinPhoto,
  buildSkinMask,
  dropNonSkinLesions,
  isSkinColor,
  skinRatioAround,
} from './skin-guard.ts';

const SKIN = [224, 172, 150];
const BLACK = [0, 0, 0];
const BLUE = [30, 60, 200];

/** 가로 w, 세로 h 사진. color(x, y) 가 [r, g, b] 를 돌려준다. */
function image(w, h, color) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = color(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return buildSkinMask(data, w, h);
}

function lesion(box, cls = 'Boxcar') {
  const probs = { Boxcar: 0, 'Ice pick': 0, Rolling: 0, 'Hypertrophic/Keloid': 0, Normal: 0 };
  probs[cls] = 1;
  const atrophic = ['Boxcar', 'Ice pick', 'Rolling'].includes(cls) ? 1 : 0;
  return { box, det_conf: 0.5, det_class: 'Normal Skin', class: cls, class_ko: cls, prob: 1, probs, atrophic_prob: atrophic };
}

function result(size, lesions) {
  return {
    image_size: size,
    conf_threshold: 0.25,
    stage2_model: 'vit_cbam',
    lesions,
    summary: { n_lesions: lesions.length, counts: {}, n_atrophic: 0, mean_atrophic_prob: 0 },
  };
}

test('피부색 판정: 살색은 통과, 검정·흰색·회색·파랑·초록은 아님', () => {
  assert.equal(isSkinColor(...SKIN), true);
  assert.equal(isSkinColor(150, 100, 80), true);
  for (const c of [BLACK, [255, 255, 255], [128, 128, 128], BLUE, [40, 160, 60]]) assert.equal(isSkinColor(...c), false);
});

test('사진 전체 비율: 살색 단색은 1, 검은 단색은 0', () => {
  assert.equal(image(40, 30, () => SKIN).ratio, 1);
  assert.equal(image(40, 30, () => BLACK).ratio, 0);
  assert.equal(image(40, 30, (x) => (x < 10 ? SKIN : BLUE)).ratio, 0.25);
});

test('① 피부색이 거의 없는 사진은 분석 전에 막는다', () => {
  assert.throws(() => assertSkinPhoto(image(40, 30, () => BLACK)), NotSkinError);
  assert.throws(() => assertSkinPhoto(image(40, 30, () => BLUE)), NotSkinError);
  assert.throws(() => assertSkinPhoto(image(100, 10, (x) => (x < 100 * MIN_IMAGE_SKIN - 1 ? SKIN : BLUE))), NotSkinError);
  assert.doesNotThrow(() => assertSkinPhoto(image(100, 10, (x) => (x < 100 * MIN_IMAGE_SKIN ? SKIN : BLUE))));
  assert.doesNotThrow(() => assertSkinPhoto(image(40, 30, () => SKIN)));
});

test('상자 주변 비율은 원본 좌표를 마스크 크기에 맞춰 계산한다', () => {
  // 마스크 100x50, 원본 1000x500. 왼쪽 절반만 살색.
  const mask = image(100, 50, (x) => (x < 50 ? SKIN : BLUE));
  assert.equal(skinRatioAround(mask, [100, 100, 200, 200], [1000, 500]), 1);
  assert.equal(skinRatioAround(mask, [700, 100, 800, 200], [1000, 500]), 0);
  assert.equal(skinRatioAround(mask, [0, 0, 1000, 500], [1000, 500]), 0.5);
});

test('② 피부색이 부족한 사진 전체 상자만 남았으면 피부 아님으로 알린다', () => {
  const mask = image(100, 100, (x) => (x < 20 ? SKIN : BLUE)); // 비율 0.2: ①은 통과
  assert.doesNotThrow(() => assertSkinPhoto(mask));
  assert.throws(() => dropNonSkinLesions(result([1000, 1000], [lesion([0, 0, 1000, 1000])]), mask), NotSkinError);
});

test('② 작은 상자는 지우지 않고, 큰 상자만 지운 뒤 요약을 다시 계산한다', () => {
  const mask = image(100, 100, (x) => (x < 20 ? SKIN : BLUE));
  const input = result([1000, 1000], [lesion([0, 0, 1000, 1000], 'Boxcar'), lesion([50, 50, 90, 90], 'Rolling'), lesion([800, 800, 840, 840], 'Normal')]);
  const output = dropNonSkinLesions(input, mask);
  assert.deepEqual(output.lesions.map((x) => x.class), ['Rolling', 'Normal']);
  assert.deepEqual(output.summary, { n_lesions: 2, counts: { Rolling: 1, Normal: 1 }, n_atrophic: 1, mean_atrophic_prob: 1 });
  assert.equal(input.lesions.length, 3, '받은 결과는 고치지 않는다');
});

test('② 피부가 충분한 사진은 큰 상자도 그대로 둔다', () => {
  const mask = image(100, 100, (x) => (x < 40 ? SKIN : BLUE));
  const input = result([1000, 1000], [lesion([0, 0, 1000, 1000])]);
  assert.equal(dropNonSkinLesions(input, mask), input);
  const none = result([1000, 1000], []);
  assert.equal(dropNonSkinLesions(none, mask), none, '후보가 원래 없으면 그대로(흉터 없음 안내)');
});
