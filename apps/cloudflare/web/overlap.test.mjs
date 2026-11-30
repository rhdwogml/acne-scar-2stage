// 실행: node --test web/overlap.test.mjs   (apps/cloudflare 폴더에서, Node 22.18 이상)
import assert from 'node:assert/strict';
import test from 'node:test';

import { boxIou, mergeOverlaps } from './overlap.ts';

function lesion(box, conf, cls = 'Boxcar') {
  const probs = { Boxcar: 0, 'Ice pick': 0, Rolling: 0, 'Hypertrophic/Keloid': 0, Normal: 0 };
  probs[cls] = 1;
  const atrophic = ['Boxcar', 'Ice pick', 'Rolling'].includes(cls) ? 1 : 0;
  return { box, det_conf: conf, det_class: cls, class: cls, class_ko: cls, prob: 1, probs, atrophic_prob: atrophic };
}

function result(lesions, size = [1000, 1000]) {
  return { image_size: size, conf_threshold: 0.25, stage2_model: 'vit_cbam', lesions, summary: { n_lesions: lesions.length, counts: {}, n_atrophic: 0, mean_atrophic_prob: 0 } };
}

test('IoU 계산', () => {
  assert.equal(boxIou([0, 0, 10, 10], [0, 0, 10, 10]), 1);
  assert.equal(boxIou([0, 0, 10, 10], [20, 20, 30, 30]), 0);
  assert.equal(boxIou([0, 0, 10, 10], [5, 0, 15, 10]), 50 / 150);
});

test('유형이 달라도 많이 겹치면 신뢰도 높은 것만 남긴다', () => {
  const input = result([lesion([100, 100, 140, 140], 0.4, 'Rolling'), lesion([102, 101, 141, 142], 0.8, 'Boxcar'), lesion([500, 500, 540, 540], 0.3, 'Ice pick')]);
  const output = mergeOverlaps(input);
  assert.deepEqual(output.lesions.map((x) => [x.class, x.det_conf]), [['Boxcar', 0.8], ['Ice pick', 0.3]]);
  assert.deepEqual(output.summary, { n_lesions: 2, counts: { Boxcar: 1, 'Ice pick': 1 }, n_atrophic: 2, mean_atrophic_prob: 1 });
  assert.equal(input.lesions.length, 3, '받은 결과는 고치지 않는다');
});

test('조금만 겹치는 이웃 후보는 둘 다 남긴다', () => {
  const input = result([lesion([100, 100, 140, 140], 0.8), lesion([130, 100, 170, 140], 0.6)]);
  assert.equal(mergeOverlaps(input), input);
});

test('작은 후보들을 감싸는 큰 상자는 지우지 않는다 (롤링 흉터는 넓게 잡히는 경우가 많다)', () => {
  const input = result([lesion([50, 50, 950, 950], 0.9, 'Rolling'), lesion([100, 100, 140, 140], 0.5), lesion([600, 600, 640, 640], 0.5)]);
  assert.equal(mergeOverlaps(input), input);
});

test('후보가 없거나 하나면 그대로 돌려준다', () => {
  const none = result([]);
  assert.equal(mergeOverlaps(none), none);
  const one = result([lesion([0, 0, 10, 10], 0.5)]);
  assert.equal(mergeOverlaps(one), one);
});
