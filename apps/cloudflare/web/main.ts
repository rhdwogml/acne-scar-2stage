import { analyzeImage, getModelInfo } from './inference';
import {
  mapping, recommend, priceEntriesFor, PRICE_PROVENANCE_LABEL, priceProvenance, serviceRegions,
} from './recommendation';
import { serviceUrl } from './service';
import { templateText } from '../source/explain/template';
import {
  SCAR_CLASSES, SCAR_CLASS_KO,
  type InferenceResult, type Lesion, type Recommendation, type RecommendedTreatment, type Region,
} from '../source/contract/types';

function element<T extends HTMLElement>(id: string): T {
  const result = document.getElementById(id);
  if (!result) throw new Error(`요소를 찾을 수 없습니다. ${id}`);
  return result as T;
}

const form = element<HTMLFormElement>('analyze-form');
const inputs = element<HTMLFieldSetElement>('inputs');
const consent = element<HTMLInputElement>('consent');
const photo = element<HTMLInputElement>('photo');
const camera = element<HTMLInputElement>('camera');
const cameraButton = element<HTMLButtonElement>('camera-button');
const confidence = element<HTMLInputElement>('confidence');
const start = element<HTMLButtonElement>('start');
const cancel = element<HTMLButtonElement>('cancel');
const progress = element<HTMLParagraphElement>('progress');
const downloadProgress = element<HTMLProgressElement>('download-progress');
const error = element<HTMLParagraphElement>('error');
const preview = element<HTMLCanvasElement>('preview');
const results = element<HTMLElement>('results');
const recommendationSection = element<HTMLElement>('recommendations');
const lesionSelect = element<HTMLSelectElement>('lesion-select');
const region = element<HTMLSelectElement>('region');
const explainButton = element<HTMLButtonElement>('explain-button');
const viewRecommendations = element<HTMLButtonElement>('view-recommendations');

type Step = 1 | 2 | 3 | 4 | 5;
const stepTitles = ['이용 동의', '사진 입력', '분석 결과', '시술 참고 정보', '지역 가격'];

let currentFile: File | undefined;
let currentImage: ImageBitmap | undefined;
let currentResult: InferenceResult | undefined;
let operation: AbortController | undefined;
let revision = 0;
let currentRecommendation: Recommendation | undefined;
let explanationRequest: AbortController | undefined;

const percentage = (value: number) => `${(value * 100).toFixed(1)}%`;
const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;
const colors = { Boxcar: '#e6194b', 'Ice pick': '#4363d8', Rolling: '#3cb44b', 'Hypertrophic/Keloid': '#f58231', Normal: '#555555' };

function textNode(tag: string, text: string): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function tableRow(values: string[], heading = false) {
  const row = document.createElement('tr');
  values.forEach((value) => row.append(textNode(heading ? 'th' : 'td', value)));
  return row;
}

function syncControls() {
  element<HTMLButtonElement>('begin').disabled = !consent.checked || Boolean(operation);
  photo.disabled = !consent.checked;
  cameraButton.disabled = !consent.checked;
  start.disabled = !consent.checked || !currentFile || Boolean(operation);
}

function showStep(step: Step) {
  if (step > 1 && !consent.checked) return;
  if (step >= 3 && !currentResult) return;
  if (step >= 4 && currentRecommendation?.status !== 'ok') return;
  document.querySelectorAll<HTMLElement>('[data-step]').forEach((section) => {
    section.hidden = Number(section.dataset.step) !== step;
  });
  document.querySelectorAll<HTMLElement>('[data-step-label]').forEach((label) => {
    if (Number(label.dataset.stepLabel) === step) label.setAttribute('aria-current', 'step');
    else label.removeAttribute('aria-current');
  });
  element('step-status').textContent = `${step} / 5 · ${stepTitles[step - 1]}`;
  element('analysis-controls').hidden = step === 1;
  element('region-controls').hidden = step < 4;
  element('references').hidden = step < 4;
  element('preview-section').hidden = !currentImage || (step !== 2 && step !== 3);
  document.querySelector<HTMLElement>(`[data-step="${step}"] h2`)?.focus();
}

function clearExplanation() {
  explanationRequest?.abort();
  explanationRequest = undefined;
  element('explanation').textContent = '';
  element('explanation-source').textContent = '';
  explainButton.disabled = false;
}

function releasePhoto() {
  currentImage?.close();
  currentImage = undefined;
  currentFile = undefined;
  currentResult = undefined;
  currentRecommendation = undefined;
  clearExplanation();
  results.hidden = true;
  recommendationSection.hidden = true;
  element('preview-section').hidden = true;
  element('file-info').textContent = '';
  preview.width = 1;
  preview.height = 1;
  lesionSelect.replaceChildren();
  element('lesion-detail').replaceChildren();
  element('type-stats').replaceChildren();
  element('treatments').replaceChildren();
  element('price-treatments').replaceChildren();
  element('reference-list').replaceChildren();
  element('analysis-notice').textContent = '';
  element('summary').textContent = '';
  element('timing').textContent = '';
}

function reset() {
  revision += 1;
  operation?.abort();
  releasePhoto();
  photo.value = '';
  camera.value = '';
  error.textContent = '';
  progress.textContent = operation ? '진행 중인 분석을 종료하고 있습니다.' : '';
  downloadProgress.hidden = true;
  cancel.disabled = true;
  inputs.disabled = Boolean(operation);
  syncControls();
  showStep(consent.checked ? 2 : 1);
}

async function selectFile(file: File | undefined) {
  if (!consent.checked || !file) return;
  reset();
  const token = revision;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size === 0 || file.size > 20 * 1024 * 1024) {
    error.textContent = '20MB 이하의 JPG, PNG, WebP 사진 한 장을 선택하세요.';
    return;
  }
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image', colorSpaceConversion: 'none' });
    if (token !== revision) { image.close(); return; }
    if (!image.width || !image.height || image.width * image.height > 32_000_000) {
      throw new Error('사진은 최대 3,200만 화소까지 지원합니다. 크기를 줄여 주세요.');
    }
    currentFile = file;
    currentImage = image;
    element('file-info').textContent = `${file.name} · ${image.width} × ${image.height} · ${(file.size / 1024 / 1024).toFixed(1)}MB`;
    element('preview-section').hidden = false;
    draw();
    syncControls();
  } catch (reason) {
    image?.close();
    if (token === revision) error.textContent = reason instanceof Error ? reason.message : '사진을 열 수 없습니다.';
  }
}

function draw() {
  if (!currentImage) return;
  // Display size only. Inference continues to use original image coordinates.
  const scale = Math.min(1, 1400 / Math.max(currentImage.width, currentImage.height));
  preview.width = Math.round(currentImage.width * scale);
  preview.height = Math.round(currentImage.height * scale);
  const context = preview.getContext('2d');
  if (!context) return;
  context.drawImage(currentImage, 0, 0, preview.width, preview.height);
  currentResult?.lesions.forEach((lesion, index) => {
    const [x1, y1, x2, y2] = lesion.box.map((coordinate) => coordinate * scale);
    context.lineWidth = index === Number(lesionSelect.value) ? 4 : 2;
    context.strokeStyle = colors[lesion.class];
    context.strokeRect(x1, y1, x2 - x1, y2 - y1);
    context.font = '14px sans-serif';
    const label = `${index + 1} ${lesion.class} ${percentage(lesion.prob)}`;
    const labelWidth = Math.min(preview.width, context.measureText(label).width + 6);
    const labelX = Math.max(0, Math.min(x1, preview.width - labelWidth));
    const labelY = Math.max(0, y1 - 19);
    context.fillStyle = colors[lesion.class];
    context.fillRect(labelX, labelY, labelWidth, 19);
    context.fillStyle = '#fff';
    context.fillText(label, labelX + 3, labelY + 14, labelWidth - 6);
  });
}

function renderLesion(lesion: Lesion | undefined) {
  const detail = element('lesion-detail');
  detail.replaceChildren();
  if (!lesion) return;
  detail.append(textNode('p', `좌표 [${lesion.box.join(', ')}] · 검출 확률 ${percentage(lesion.det_conf)} · 분류 ${lesion.class_ko} · 패인 흉터 합산 확률 ${percentage(lesion.atrophic_prob)}`));
  const table = document.createElement('table');
  table.border = '1';
  table.append(tableRow(['유형', '분류 확률'], true));
  SCAR_CLASSES.forEach((type) => table.append(tableRow([type, percentage(lesion.probs[type])])));
  detail.append(table);
}

function referenceLink(number: number) {
  const anchor = document.createElement('a');
  anchor.textContent = `[${number}]`;
  anchor.href = `#reference-${number}`;
  return anchor;
}

function addSourceLink(parent: HTMLElement, source: string) {
  let url: URL | undefined;
  try { url = new URL(source); } catch { /* Local capture identifiers are rendered as text. */ }
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    parent.textContent = source;
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = url.href;
  anchor.textContent = source;
  anchor.target = '_blank';
  anchor.rel = 'noreferrer';
  parent.append(anchor);
}

function treatmentNode(treatment: RecommendedTreatment, includePrice = false) {
  const section = document.createElement('article');
  section.append(textNode('h4', `${treatment.rank}. ${treatment.name}`));
  section.append(textNode('p', treatment.summary));
  const evidence = textNode('p', `문헌 근거 ${treatment.evidence} `);
  treatment.refs.forEach((reference) => evidence.append(referenceLink(reference), ' '));
  section.append(evidence);
  if (!includePrice) return section;
  const price = treatment.price;
  const lines = [`${PRICE_PROVENANCE_LABEL} · ${price.region}`];
  if (price.status === 'ok' && price.average !== null) lines.push(`1회 정가 평균 ${won(price.average)}`);
  else if (price.range) lines.push(`표본 부족 · 범위 ${won(price.range[0])} ~ ${won(price.range[1])}`);
  else lines.push('정가 자료 없음');
  if (price.promotion_min !== null) lines.push(`행사 최저 ${won(price.promotion_min)}`);
  if (price.collected_month) lines.push(`${price.collected_month} · 정가 ${price.n_clinics}곳`);
  section.append(textNode('p', lines.join(' / ')));
  const entries = priceEntriesFor(price.region, treatment.treatment);
  if (entries.length) {
    const details = document.createElement('details');
    details.append(textNode('summary', `가격 원문과 출처 ${entries.length}건`));
    const list = document.createElement('ul');
    entries.forEach((entry) => {
      const item = document.createElement('li');
      item.textContent = `${entry.clinic} · ${entry.treatment_raw} · ${won(entry.price)} / ${entry.price_unit} · ${entry.is_promotion ? '행사' : '정가'} · ${entry.collected_month} · `;
      const source = document.createElement('span');
      addSourceLink(source, entry.source);
      item.append(source);
      list.append(item);
    });
    details.append(list);
    section.append(details);
  }
  return section;
}

function renderRecommendations() {
  if (!currentResult) return;
  const recommendation = recommend(currentResult, region.value as Region);
  currentRecommendation = recommendation;
  const treatments = element('treatments');
  treatments.replaceChildren();
  const statusText = {
    no_lesion: '흉터 후보가 검출되지 않았습니다. 밝고 선명한 사진으로 다시 시도할 수 있습니다.',
    normal_only: '검출된 모든 영역을 모델이 Normal로 분류해 시술 후보를 표시하지 않습니다.',
    below_threshold: '추천 기준에 도달한 유형이 없습니다.',
    ok: `${recommendation.n_ambiguous_lesions}개 영역에서 Boxcar와 Ice pick의 구분이 모호합니다.`,
  };
  treatments.append(textNode('p', statusText[recommendation.status]));
  recommendation.groups.forEach((group) => {
    const section = document.createElement('section');
    section.append(textNode('h3', `${group.label} · ${group.count}개 · ${group.ambiguous ? '두 유형 합산' : '평균'} 확률 ${percentage(group.mean_prob)}`));
    group.treatments.forEach((treatment) => section.append(treatmentNode(treatment)));
    treatments.append(section);
  });
  recommendation.common.forEach((common) => {
    const section = document.createElement('section');
    section.append(textNode('h3', `${common.types.join(' + ')} 공통 후보`));
    common.treatments.forEach((treatment) => section.append(treatmentNode(treatment)));
    treatments.append(section);
  });
  const priceTreatments = element('price-treatments');
  priceTreatments.replaceChildren();
  const unique = new Map<string, RecommendedTreatment>();
  recommendation.groups.forEach((group) => group.treatments.forEach((treatment) => {
    if (!unique.has(treatment.treatment)) unique.set(treatment.treatment, treatment);
  }));
  recommendation.common.forEach((common) => common.treatments.forEach((treatment) => {
    if (!unique.has(treatment.treatment)) unique.set(treatment.treatment, treatment);
  }));
  unique.forEach((treatment) => priceTreatments.append(treatmentNode(treatment, true)));
  const references = element('reference-list');
  references.replaceChildren();
  Object.entries(mapping.references).forEach(([number, title]) => {
    const item = textNode('li', `[${number}] ${title}`);
    item.id = `reference-${number}`;
    references.append(item);
  });
  element('analysis-notice').textContent = recommendation.status === 'ok'
    ? '시술 추천 보기에서 유형별 문헌과 상담 후보를 확인하세요.'
    : statusText[recommendation.status];
  viewRecommendations.hidden = recommendation.status !== 'ok';
}

async function explainRecommendation() {
  if (!currentResult || !currentRecommendation || currentRecommendation.status !== 'ok') return;
  clearExplanation();
  const controller = new AbortController();
  explanationRequest = controller;
  const snapshot = currentRecommendation;
  explainButton.disabled = true;
  element('explanation-source').textContent = '설명을 준비하고 있습니다.';
  try {
    const response = await fetch(serviceUrl('/api/explain'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({
        region: snapshot.region,
        predictions: currentResult.lesions.map((lesion) => ({ class: lesion.class, probs: lesion.probs })),
      }),
    });
    if (!response.ok) throw new Error('설명 요청에 실패했습니다.');
    const result = await response.json();
    if (typeof result.text !== 'string' || !['gemini', 'template'].includes(result.source)) throw new Error('설명 응답이 올바르지 않습니다.');
    if (explanationRequest !== controller || controller.signal.aborted) return;
    element('explanation').textContent = result.text;
    element('explanation-source').textContent = result.source === 'gemini' ? 'AI 설명 · 추천 규칙 결과 기반' : '기본 설명 · 추천 규칙 결과 기반';
  } catch {
    if (explanationRequest !== controller || controller.signal.aborted) return;
    element('explanation').textContent = templateText(snapshot);
    element('explanation-source').textContent = '기본 설명 · 추천 규칙 결과 기반';
  } finally {
    if (explanationRequest === controller) {
      explanationRequest = undefined;
      explainButton.disabled = false;
    }
  }
}

function renderResult(result: InferenceResult) {
  currentResult = result;
  const count = result.summary.n_lesions;
  element('summary').textContent = `${result.image_size.join(' × ')} 사진에서 후보 ${count}개 검출 · 위축성 유형 분류 ${result.summary.n_atrophic}개 · 검출 기준 ${result.conf_threshold}`;
  element('timing').textContent = result.timing_ms ? `총 ${(result.timing_ms.total / 1000).toFixed(1)}초 · 모델 로딩 ${(result.timing_ms.model_load / 1000).toFixed(1)}초 · 검출 ${(result.timing_ms.detect / 1000).toFixed(1)}초 · 분류 ${(result.timing_ms.classify / 1000).toFixed(1)}초` : '';
  const stats = element('type-stats');
  stats.replaceChildren();
  SCAR_CLASSES.forEach((type) => {
    const lesions = result.lesions.filter((lesion) => lesion.class === type);
    const mean = lesions.length ? percentage(lesions.reduce((sum, lesion) => sum + lesion.prob, 0) / lesions.length) : '—';
    stats.append(tableRow([`${type} (${SCAR_CLASS_KO[type]})`, String(lesions.length), mean]));
  });
  lesionSelect.replaceChildren();
  result.lesions.forEach((lesion, index) => lesionSelect.add(new Option(`${index + 1}. ${lesion.class} ${percentage(lesion.prob)}`, String(index))));
  lesionSelect.disabled = !count;
  renderLesion(result.lesions[0]);
  draw();
  renderRecommendations();
  showStep(3);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentFile || !consent.checked || operation || !form.reportValidity()) return;
  const controller = new AbortController();
  operation = controller;
  const token = revision;
  inputs.disabled = true;
  cancel.disabled = false;
  currentResult = undefined;
  currentRecommendation = undefined;
  clearExplanation();
  results.hidden = true;
  recommendationSection.hidden = true;
  error.textContent = '';
  draw();
  try {
    const result = await analyzeImage(currentFile, {
      conf: Number(confidence.value), signal: controller.signal,
      onProgress: ({ stage, loaded, total }) => {
        if (controller.signal.aborted || token !== revision) return;
        const messages = { download: '모델 다운로드 중', load: '모델 준비 중', detect: '흉터 위치 검출 중', classify: '흉터 유형 분류 중' };
        const amount = total ? stage === 'download'
          ? ` ${((loaded ?? 0) / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)}MiB`
          : ` ${loaded ?? 0} / ${total}개` : '';
        progress.textContent = `${messages[stage]}${amount}`;
        downloadProgress.hidden = !total;
        if (total) { downloadProgress.max = total; downloadProgress.value = loaded ?? 0; }
      },
    });
    if (controller.signal.aborted || token !== revision) return;
    renderResult(result);
    progress.textContent = '분석 완료';
  } catch (reason) {
    if (token !== revision) return;
    if (controller.signal.aborted) progress.textContent = '분석을 취소했습니다.';
    else {
      progress.textContent = '';
      error.textContent = reason instanceof Error ? reason.message : '분석하지 못했습니다. 새로고침 후 다시 시도하세요.';
    }
  } finally {
    if (operation === controller) {
      operation = undefined;
      inputs.disabled = false;
      cancel.disabled = true;
      downloadProgress.hidden = true;
      if (token !== revision) progress.textContent = '';
      syncControls();
    }
  }
});

consent.addEventListener('change', () => { if (!consent.checked) reset(); syncControls(); });
element('begin').addEventListener('click', () => showStep(2));
element('back-consent').addEventListener('click', () => showStep(1));
viewRecommendations.addEventListener('click', () => showStep(4));
element('view-prices').addEventListener('click', () => showStep(5));
element('back-results').addEventListener('click', () => showStep(3));
element('back-recommendations').addEventListener('click', () => showStep(4));
element('choose-another').addEventListener('click', () => showStep(2));
element('prices-new-photo').addEventListener('click', reset);
explainButton.addEventListener('click', () => { void explainRecommendation(); });
photo.addEventListener('change', () => { void selectFile(photo.files?.[0]); });
camera.addEventListener('change', () => { void selectFile(camera.files?.[0]); });
cameraButton.addEventListener('click', () => camera.click());
element('reset').addEventListener('click', reset);
cancel.addEventListener('click', () => { operation?.abort(); cancel.disabled = true; progress.textContent = '진행 중인 연산이 끝나면 취소합니다.'; });
region.addEventListener('change', () => { clearExplanation(); renderRecommendations(); });
lesionSelect.addEventListener('change', () => { renderLesion(currentResult?.lesions[Number(lesionSelect.value)]); draw(); });
element('download-json').addEventListener('click', () => {
  if (!currentResult) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentResult, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'scar-analysis.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
window.addEventListener('pagehide', reset);
serviceRegions.forEach((name) => region.add(new Option(name, name)));
element('price-notice').textContent = priceProvenance.notice;
element('price-updated').textContent = `자료 갱신일 ${priceProvenance.updated}`;
getModelInfo().then((info) => {
  const mib = ((info.detector.size + info.classifier.size) / 1024 / 1024).toFixed(1);
  const precision = info.classifier.precision === 'int8' ? 'INT8' : 'FP32';
  element('model-info').textContent = `모델 첫 다운로드 약 ${mib}MiB · ViT-CBAM ${precision} ONNX · 저장소 ${info.source.commit.slice(0, 7)}`;
}).catch((reason) => {
  element('model-info').textContent = reason instanceof Error ? reason.message : '모델 정보를 확인하지 못했습니다.';
});
syncControls();
showStep(1);
