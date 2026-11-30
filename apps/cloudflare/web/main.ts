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
let maxVisitedStep: Step = 1;
let activeStep: Step = 1;
let selectionVersion = 0;
let readingPhoto = false;
// Entries opt in without changing the other design variants' behavior.
const enhancedUX = ['cobalt', 'muse'].includes(document.body.dataset.ux ?? '');
const cobaltService = document.body.dataset.cobaltEdition === 'clarity';
const compactCobalt = matchMedia('(max-width: 767px)');
let analysisPhase = 0;

function syncJourneyUX() {
  if (!enhancedUX) return;
  const write = (id: string, value: string) => {
    const node = element(id);
    if (node.textContent !== value) node.textContent = value;
  };
  document.querySelectorAll<HTMLButtonElement>('[data-step-go]').forEach(button => {
    const target = Number(button.dataset.stepGo);
    const state = target === activeStep ? '현재 단계' : operation ? '분석 중' : readingPhoto ? '확인 중' : button.disabled ? '진행 전' : '이동 가능';
    const caption = button.querySelector('.ux-step-state');
    if (caption && caption.textContent !== state) caption.textContent = state;
    button.setAttribute('aria-label', `${stepTitles[target - 1]} · ${state}`);
  });
  const hasPhoto = Boolean(currentFile);
  if (cobaltService) {
    const picker = document.querySelector('[data-photo-picker-label]');
    if (picker) picker.textContent = hasPhoto ? '다른 사진으로 바꾸기' : '사진 선택하기';
    element('upload-title').textContent = hasPhoto ? '사진이 준비됐어요' : '분석할 사진을 선택해 주세요';
    document.body.dataset.photoState = readingPhoto ? 'reading' : operation ? 'analyzing' : hasPhoto ? 'ready' : 'empty';
    const previous = document.getElementById('cb-previous-result');
    if (previous) previous.hidden = !currentResult || Boolean(operation) || readingPhoto;
    const meter = document.getElementById('cb-journey-progress') as HTMLProgressElement | null;
    if (meter) { meter.value = activeStep; meter.setAttribute('aria-valuetext', `${activeStep} / 5 · ${stepTitles[activeStep - 1]}`); }
  }
  write('ux-photo-next', readingPhoto ? '새 사진을 확인하고 있어요. 잠시 기다려 주세요.'
    : operation ? '사진을 분석 중입니다. 아래 진행 상태를 확인해 주세요.'
    : hasPhoto ? '사진이 준비됐어요. 미리보기를 확인한 뒤 ‘이 사진 분석하기’를 눌러 주세요.'
    : '먼저 사진을 선택해 주세요. 선택 후 미리보기를 확인하고 분석할 수 있어요.');
  element('ux-analysis-progress').hidden = !operation;
  element('ux-error-help').hidden = !error.textContent;
  if (error.textContent) write('ux-error-help', hasPhoto
    ? '선택한 사진은 유지됩니다. 사진을 다시 선택하거나 ‘이 사진 분석하기’를 눌러 재시도해 주세요.'
    : 'JPG·PNG·WebP 형식, 20MiB 이하의 사진을 선택해 주세요. 큰 사진은 크기를 줄인 뒤 다시 선택해 주세요.');
  document.querySelectorAll<HTMLElement>('[data-phase]').forEach(node => {
    const phase = Number(node.dataset.phase);
    node.dataset.finished = String(phase < analysisPhase);
    if (phase === analysisPhase) node.setAttribute('aria-current', 'step');
    else node.removeAttribute('aria-current');
  });
  element<HTMLButtonElement>('reset').disabled = !hasPhoto || Boolean(operation) || readingPhoto;
  // Keep the same canvas node and listeners while bringing it into reading order.
  const destination = activeStep === 3 ? element('ux-result-photo-slot')
    : cobaltService && activeStep === 2 && compactCobalt.matches ? element('cb-photo-slot') : element('workspace');
  const photoPanel = element('preview-section');
  if (photoPanel.parentElement !== destination) destination.append(photoPanel);
  const hasCandidates = Boolean(currentResult?.lesions.length);
  element('ux-lesion-panel').hidden = !hasCandidates;
  const toggle = element<HTMLInputElement>('show-boxes').closest('label');
  if (toggle) toggle.hidden = activeStep !== 3 || !hasCandidates;
  const photoNote = photoPanel.querySelector<HTMLElement>('.data-note');
  if (photoNote) photoNote.textContent = activeStep === 2
    ? '흉터 부위가 선명하게 보이는지 확인해 주세요. 다른 사진을 선택할 수도 있어요.'
    : hasCandidates ? '사진의 번호를 누르거나 영역 목록에서 선택하면 해당 결과가 표시됩니다.'
    : '표시된 후보가 없습니다. 검출되지 않았다고 흉터가 없는 것은 아닙니다.';
  const status = currentRecommendation?.status;
  const messages = {
    no_lesion: '이번 사진에서 후보를 찾지 못했어요. 밝고 고른 조명에서 흉터 부위에 초점을 맞춰 다시 촬영해 주세요.',
    normal_only: '모든 후보가 Normal로 분류되어 시술·가격 단계는 제공하지 않아요. 피부가 정상이라는 진단은 아닙니다.',
    below_threshold: '시술 참고 정보를 연결할 기준에 도달하지 못했어요. 영역별 결과를 확인하거나 다른 사진을 선택해 주세요.',
    ok: '사진의 번호를 선택해 유형을 살펴보세요. 확인 후 시술 참고 정보로 이어갈 수 있어요.',
  };
  write('ux-result-next', status ? messages[status] : '');
  const choose = element<HTMLButtonElement>('choose-another');
  choose.classList.toggle('primary', Boolean(status && status !== 'ok'));
  choose.classList.toggle('button', Boolean(status && status !== 'ok'));
  choose.classList.toggle('text-button', !status || status === 'ok');
  choose.textContent = status === 'no_lesion' ? '다시 촬영·사진 선택' : '다른 사진 선택';
}

function confirmDiscard(action: () => void, trigger: HTMLElement) {
  if (!enhancedUX || (!currentFile && !readingPhoto && !operation)) { action(); return; }
  const dialog = element<HTMLDialogElement>('ux-reset-dialog');
  if (dialog.open) return;
  const keep = element<HTMLButtonElement>('ux-reset-keep');
  const remove = element<HTMLButtonElement>('ux-reset-confirm');
  let committed = false;
  const close = () => dialog.close();
  const commit = () => { committed = true; dialog.close(); action(); };
  const cleanup = () => {
    keep.removeEventListener('click', close);
    remove.removeEventListener('click', commit);
    if (!committed && trigger.isConnected) trigger.focus();
    else document.querySelector<HTMLElement>(`[data-step="${activeStep}"] h1, [data-step="${activeStep}"] h2`)?.focus({preventScroll:true});
  };
  keep.addEventListener('click', close);
  remove.addEventListener('click', commit);
  dialog.addEventListener('close', cleanup, {once:true});
  dialog.showModal();
  keep.focus();
}

function requestReset(event: Event) {
  confirmDiscard(reset, event.currentTarget as HTMLElement);
}

const percentage = (value: number) => `${(value * 100).toFixed(1)}%`;
const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;
// 유형별 상자·이름표 색. [CSS 변수, 변수를 읽지 못했을 때 쓸 값(styles.css 의 값과 같다)]
// 스크립트가 스타일시트보다 먼저 실행된 기기에서는 변수가 빈 값이라 상자가 검정, 이름표가 흰 바탕에 흰 글씨로 나왔다.
// 그래서 한 번만 읽지 않고 그릴 때마다 읽으며, 비어 있으면 기본값을 쓴다.
const colorTokens = {
  Boxcar: ['--scar-boxcar', '#a33d6c'],
  'Ice pick': ['--scar-ice', '#2b63a8'],
  Rolling: ['--scar-rolling', '#00745b'],
  'Hypertrophic/Keloid': ['--scar-hypertrophic', '#96501d'],
  Normal: ['--scar-normal', '#58636b'],
} as const;

function scarColors(): Record<keyof typeof colorTokens, string> {
  const tokens = getComputedStyle(document.documentElement);
  const read = ([name, fallback]: readonly [string, string]) => tokens.getPropertyValue(name).trim() || fallback;
  return {
    Boxcar: read(colorTokens.Boxcar),
    'Ice pick': read(colorTokens['Ice pick']),
    Rolling: read(colorTokens.Rolling),
    'Hypertrophic/Keloid': read(colorTokens['Hypertrophic/Keloid']),
    Normal: read(colorTokens.Normal),
  };
}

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
  photo.disabled = !consent.checked || Boolean(operation);
  cameraButton.disabled = !consent.checked || Boolean(operation);
  start.disabled = !consent.checked || !currentFile || Boolean(operation) || readingPhoto;
  document.querySelectorAll<HTMLButtonElement>('[data-step-go]').forEach((button) => {
    const target = Number(button.dataset.stepGo);
    button.disabled = Boolean(operation) || readingPhoto || target > maxVisitedStep
      || (target > 1 && !consent.checked) || (target >= 3 && !currentResult)
      || (target >= 4 && currentRecommendation?.status !== 'ok');
  });
  document.querySelectorAll<HTMLButtonElement>('[data-home]').forEach((button) => {
    button.disabled = Boolean(operation) || readingPhoto;
  });
  syncJourneyUX();
}

function showStep(step: Step, internal = false) {
  if ((operation || readingPhoto) && !internal) return;
  if (step > 1 && !consent.checked) return;
  if (step >= 3 && !currentResult) return;
  if (step >= 4 && currentRecommendation?.status !== 'ok') return;
  activeStep = step;
  document.body.dataset.step = String(step);
  maxVisitedStep = Math.max(maxVisitedStep, step) as Step;
  element('workspace').dataset.view = String(step);
  element('workspace').dataset.hasPhoto = String(Boolean(currentImage));
  document.querySelectorAll<HTMLElement>('[data-step]').forEach((section) => {
    section.hidden = Number(section.dataset.step) !== step;
  });
  document.querySelectorAll<HTMLElement>('[data-step-label]').forEach((label) => {
    if (Number(label.dataset.stepLabel) === step) label.setAttribute('aria-current', 'step');
    else label.removeAttribute('aria-current');
    label.dataset.complete = String(Number(label.dataset.stepLabel) < step);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-step-go]').forEach((button) => {
    const target = Number(button.dataset.stepGo);
    button.disabled = target > maxVisitedStep || (target > 1 && !consent.checked)
      || (target >= 3 && !currentResult) || (target >= 4 && currentRecommendation?.status !== 'ok');
  });
  element('step-status').textContent = `${step} / 5 · ${stepTitles[step - 1]}`;
  element('analysis-controls').hidden = step === 1;
  element('region-controls').hidden = step < 4;
  element('references').hidden = step < 4;
  element('preview-section').hidden = !currentImage || (step !== 2 && step !== 3);
  progress.hidden = step > 3;
  syncControls();
  document.querySelector<HTMLElement>(`[data-step="${step}"] h1, [data-step="${step}"] h2`)?.focus({ preventScroll: true });
  if (step > 1) element('main-content').scrollIntoView({ block: 'start', behavior: 'instant' });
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
  element('workspace').dataset.hasPhoto = 'false';
  element('result-count').textContent = '—';
  element('atrophic-count').textContent = '—';
  element('upload-title').textContent = '사진을 여기에 놓아주세요';
  element<HTMLInputElement>('show-boxes').checked = true;
}

function reset() {
  revision += 1;
  selectionVersion += 1;
  readingPhoto = false;
  maxVisitedStep = consent.checked ? 2 : 1;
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
  showStep(consent.checked ? 2 : 1, true);
  if (enhancedUX) document.dispatchEvent(new Event('painkiller:reset'));
}

async function selectFile(file: File | undefined) {
  if (!consent.checked || !file || operation) return;
  const token = ++selectionVersion;
  readingPhoto = false;
  error.textContent = '';
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size === 0 || file.size > 20 * 1024 * 1024) {
    error.textContent = '20MiB 이하의 JPG, PNG, WebP 사진 한 장을 선택하세요. 기존 사진과 결과는 유지됩니다.';
    syncControls();
    return;
  }
  readingPhoto = true;
  element('file-info').setAttribute('aria-busy', 'true');
  syncControls();
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image', colorSpaceConversion: 'none' });
    if (token !== selectionVersion) { image.close(); return; }
    if (!image.width || !image.height || image.width * image.height > 32_000_000) {
      throw new Error('사진은 최대 3,200만 화소까지 지원합니다. 크기를 줄여 주세요.');
    }
    revision += 1;
    releasePhoto();
    maxVisitedStep = 2;
    progress.textContent = '';
    currentFile = file;
    currentImage = image;
    element('file-info').textContent = `${file.name} · ${image.width} × ${image.height} · ${(file.size / 1024 / 1024).toFixed(1)}MB`;
    element('preview-section').hidden = false;
    element('upload-title').textContent = '사진이 준비되었어요';
    element('workspace').dataset.hasPhoto = 'true';
    draw();
    readingPhoto = false;
    showStep(2);
  } catch (reason) {
    image?.close();
    if (token === selectionVersion) error.textContent = `${reason instanceof Error ? reason.message : '사진을 열 수 없습니다.'} 기존 사진과 결과는 유지됩니다.`;
  } finally {
    if (token === selectionVersion) {
      readingPhoto = false;
      element('file-info').removeAttribute('aria-busy');
      syncControls();
    }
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
  if (!element<HTMLInputElement>('show-boxes').checked) return;
  const colors = scarColors();
  const lesions = currentResult?.lesions ?? [];
  const selected = Number(lesionSelect.value);
  // 이름표가 서로 덮지 않도록 선택하지 않은 후보에는 번호만 붙이고, 선택한 후보만 유형·확률까지 적어 맨 위에 그린다.
  const drawLesion = (lesion: Lesion, index: number, active: boolean) => {
    const [x1, y1, x2, y2] = lesion.box.map((coordinate) => coordinate * scale);
    context.lineWidth = active ? 4 : 2;
    context.strokeStyle = colors[lesion.class];
    context.strokeRect(x1, y1, x2 - x1, y2 - y1);
    context.font = active ? '14px sans-serif' : '12px sans-serif';
    const label = active ? `${index + 1} ${lesion.class} ${percentage(lesion.prob)}` : `${index + 1}`;
    const labelHeight = active ? 19 : 16;
    const labelWidth = Math.min(preview.width, context.measureText(label).width + 6);
    const labelX = Math.max(0, Math.min(x1, preview.width - labelWidth));
    const labelY = Math.max(0, y1 - labelHeight);
    context.fillStyle = colors[lesion.class];
    context.fillRect(labelX, labelY, labelWidth, labelHeight);
    context.fillStyle = '#fff';
    context.fillText(label, labelX + 3, labelY + labelHeight - 5, labelWidth - 6);
  };
  lesions.forEach((lesion, index) => { if (index !== selected) drawLesion(lesion, index, false); });
  if (lesions[selected]) drawLesion(lesions[selected], selected, true);
}

function renderLesion(lesion: Lesion | undefined) {
  const detail = element('lesion-detail');
  detail.replaceChildren();
  if (!lesion) return;
  const meta = textNode('p', `${lesion.class_ko} 유형으로 분류 · 패인 흉터 합산 확률 ${percentage(lesion.atrophic_prob)}`);
  meta.className = 'lesion-meta';
  detail.append(meta);
  const refined = Boolean(document.body.dataset.refined);
  if (refined) {
    const explanation: Record<string, [string, string]> = {
      'Ice pick': ['입구가 좁고 아래로 깊게 이어지는 모양이에요. 사진만으로 깊이를 확정할 수는 없어요.', '제 흉터의 깊이는 어느 정도인가요?'],
      'Boxcar': ['주변 피부와 경계가 비교적 뚜렷하고, 바닥이 넓게 패인 형태예요.', '경계와 깊이를 함께 살펴봐 주실 수 있나요?'],
      'Rolling': ['넓은 범위가 완만하게 내려가며, 물결 같은 굴곡으로 보이는 형태예요.', '이 굴곡에서 함께 확인할 부분이 있나요?'],
      'Normal': ['모델이 이 영역을 정상 피부로 분류했어요. 흉터가 없다는 확정은 아니며 사진의 빛과 선명도에 따라 달라질 수 있어요.', '사진에서 신경 쓰였던 부분도 함께 봐 주실 수 있나요?'],
      'Hypertrophic/Keloid': ['모델이 패인 흉터와 다른 유형으로 분류한 영역이에요. 실제 피부의 상태는 전문의가 확인해야 해요.', '이 부위는 패인 흉터와 어떻게 다른가요?'],
    };
    const copy = explanation[lesion.class];
    if (copy) {
      const plain = document.createElement('section');
      plain.className = 'result-plain';
      plain.append(textNode('h4', '이 영역은 이렇게 이해해요'), textNode('p', copy[0]));
      const question = textNode('p', '상담에서 물어보기 · “' + copy[1] + '”');
      question.className = 'result-question';
      plain.append(question);
      detail.append(plain);
    }
  }
  const list = document.createElement('div');
  list.className = 'probability-list';
  list.setAttribute('aria-label', '선택한 영역의 유형별 분류 확률');
  SCAR_CLASSES.forEach((type) => {
    const row = document.createElement('div');
    row.className = 'probability-row';
    const value = textNode('span', percentage(lesion.probs[type]));
    value.className = 'prob-value';
    const meter = document.createElement('span');
    meter.className = 'probability-meter';
    meter.setAttribute('aria-hidden', 'true');
    meter.style.setProperty('--probability', percentage(lesion.probs[type]));
    row.append(textNode('span', SCAR_CLASS_KO[type]), meter, value);
    list.append(row);
  });
  if (refined) {
    const probabilities = document.createElement('details');
    probabilities.className = 'advanced';
    probabilities.append(textNode('summary', '유형별 분류 확률 자세히 보기'), list);
    detail.append(probabilities);
  } else detail.append(list);
  const coordinates = document.createElement('details');
  coordinates.className = 'advanced';
  coordinates.append(textNode('summary', '영역 좌표와 검출 확률'));
  coordinates.append(textNode('p', `원본 좌표 [${lesion.box.join(', ')}] · 검출 확률 ${percentage(lesion.det_conf)}`));
  detail.append(coordinates);
}

function referenceLink(number: number) {
  const anchor = document.createElement('a');
  anchor.textContent = `[${number}]`;
  anchor.href = `#reference-${number}`;
  anchor.addEventListener('click', (event) => {
    event.preventDefault();
    element<HTMLDetailsElement>('references').open = true;
    const item = document.getElementById(`reference-${number}`);
    item?.scrollIntoView({ block: 'center' });
    item?.focus({ preventScroll: true });
  });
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
  anchor.textContent = '출처 보기';
  anchor.setAttribute('aria-label', `가격 자료 출처 보기: ${url.hostname}`);
  anchor.target = '_blank';
  anchor.rel = 'noreferrer';
  parent.append(anchor);
}

function treatmentNode(treatment: RecommendedTreatment, includePrice = false) {
  const section = document.createElement('article');
  section.className = includePrice ? 'price-card' : 'treatment-card';
  section.append(textNode('h4', treatment.name));
  section.append(textNode('p', treatment.summary));
  const evidence = textNode('p', `문헌 근거 ${treatment.evidence} `);
  evidence.className = 'evidence';
  treatment.refs.forEach((reference) => evidence.append(referenceLink(reference), ' '));
  section.append(evidence);
  if (!includePrice) return section;
  const price = treatment.price;
  const priceMain = document.createElement('div');
  priceMain.className = 'price-main';
  const priceLabel = price.status === 'ok' && price.average !== null
    ? '1회 정가 평균 · 시연용' : price.range ? '표본 부족 · 시연용 가격 범위' : '정가 자료';
  priceMain.append(textNode('span', priceLabel));
  const amount = textNode('strong', price.status === 'ok' && price.average !== null
    ? won(price.average) : price.range ? `${won(price.range[0])} ~ ${won(price.range[1])}` : '아직 자료가 없어요');
  if (price.range && price.status !== 'ok') amount.className = 'price-range';
  priceMain.append(amount);
  section.append(priceMain);
  const priceMeta = document.createElement('div');
  priceMeta.className = 'price-meta';
  priceMeta.append(textNode('span', `${price.region} · 정가 ${price.n_clinics}곳`));
  priceMeta.append(textNode('span', price.collected_month ? `${price.collected_month} 수집` : '미수집'));
  section.append(priceMeta);
  if (price.promotion_min !== null) {
    const promotion = document.createElement('div');
    promotion.className = 'promotion';
    promotion.append(textNode('span', '별도 행사 최저가'), textNode('strong', won(price.promotion_min)));
    section.append(promotion);
  }
  const provenance = textNode('p', PRICE_PROVENANCE_LABEL);
  provenance.className = 'data-note';
  section.append(provenance);
  const entries = priceEntriesFor(price.region, treatment.treatment);
  if (entries.length) {
    const details = document.createElement('details');
    details.className = 'price-sources';
    details.append(textNode('summary', `가격 원문과 출처 ${entries.length}건`));
    const list = document.createElement('ul');
    let shown = 0;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'text-button';
    const appendEntries = () => {
    entries.slice(shown, shown + 20).forEach((entry) => {
      const item = document.createElement('li');
      item.textContent = `${entry.clinic} · ${entry.treatment_raw} · ${won(entry.price)} / ${entry.price_unit} · ${entry.is_promotion ? '행사' : '정가'} · ${entry.collected_month} · `;
      const source = document.createElement('span');
      addSourceLink(source, entry.source);
      item.append(source);
      list.append(item);
    });
    shown = Math.min(shown + 20, entries.length);
    more.textContent = `20건 더 보기 · ${shown} / ${entries.length}건`;
    more.hidden = shown >= entries.length;
    };
    appendEntries();
    more.addEventListener('click', () => {
      const previousCount = shown;
      appendEntries();
      const nextItem = list.children[previousCount] as HTMLElement | undefined;
      if (nextItem) { nextItem.tabIndex = -1; nextItem.focus({ preventScroll: true }); }
    });
    details.append(list);
    details.append(more);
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
    section.className = 'treatment-group';
    section.append(textNode('h3', `${group.label} · ${group.count}개 · ${group.ambiguous ? '두 유형 합산' : '평균'} 확률 ${percentage(group.mean_prob)}`));
    const cards = document.createElement('div');
    cards.className = 'treatment-cards';
    group.treatments.forEach((treatment) => cards.append(treatmentNode(treatment)));
    section.append(cards);
    treatments.append(section);
  });
  recommendation.common.forEach((common) => {
    const section = document.createElement('section');
    section.className = 'treatment-group';
    section.append(textNode('h3', `${common.types.join(' + ')} 공통 후보`));
    const cards = document.createElement('div');
    cards.className = 'treatment-cards';
    common.treatments.forEach((treatment) => cards.append(treatmentNode(treatment)));
    section.append(cards);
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
  document.dispatchEvent(new Event('painkiller:prices'));
  const references = element('reference-list');
  references.replaceChildren();
  Object.entries(mapping.references).forEach(([number, title]) => {
    const item = textNode('li', `[${number}] ${title}`);
    item.id = `reference-${number}`;
    item.tabIndex = -1;
    references.append(item);
  });
  element('analysis-notice').textContent = recommendation.status === 'ok'
    ? '유형별 시술 참고 정보를 보며 전문의와 상담할 내용을 준비해 보세요.'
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
  element('result-count').textContent = count.toLocaleString('ko-KR');
  element('atrophic-count').textContent = result.summary.n_atrophic.toLocaleString('ko-KR');
  element('summary').textContent = `${result.image_size.join(' × ')} 사진에서 후보 ${count}개 검출 · 위축성 유형 분류 ${result.summary.n_atrophic}개 · 검출 기준 ${result.conf_threshold}`;
  element('timing').textContent = result.timing_ms ? `총 ${(result.timing_ms.total / 1000).toFixed(1)}초 · 모델 로딩 ${(result.timing_ms.model_load / 1000).toFixed(1)}초 · 검출 ${(result.timing_ms.detect / 1000).toFixed(1)}초 · 분류 ${(result.timing_ms.classify / 1000).toFixed(1)}초` : '';
  const stats = element('type-stats');
  stats.replaceChildren();
  SCAR_CLASSES.forEach((type) => {
    const lesions = result.lesions.filter((lesion) => lesion.class === type);
    const mean = lesions.length ? percentage(lesions.reduce((sum, lesion) => sum + lesion.prob, 0) / lesions.length) : '—';
    const row = tableRow(['', String(lesions.length), '']);
    const ko = textNode('span', SCAR_CLASS_KO[type]);
    ko.className = 'type-label';
    const en = textNode('span', type);
    en.className = 'type-english';
    row.cells[0].append(ko, en);
    const probability = document.createElement('div');
    probability.className = 'probability';
    probability.append(textNode('span', mean));
    const meter = document.createElement('span');
    meter.className = 'probability-meter';
    meter.setAttribute('aria-hidden', 'true');
    meter.style.setProperty('--probability', mean === '—' ? '0%' : mean);
    probability.append(meter);
    row.cells[2].append(probability);
    stats.append(row);
  });
  lesionSelect.replaceChildren();
  result.lesions.forEach((lesion, index) => lesionSelect.add(new Option(cobaltService
    ? `영역 ${index + 1} · ${lesion.class_ko} · ${percentage(lesion.prob)}`
    : `${index + 1}. ${lesion.class} ${percentage(lesion.prob)}`, String(index))));
  if (cobaltService) {
    element('results-title').textContent = count ? '사진 속 후보를 함께 살펴봐요' : '이번 사진에서는 후보를 찾지 못했어요';
    element('cb-result-description').textContent = count
      ? '먼저 사진에서 위치를 확인하고, 선택한 영역의 설명을 읽어 보세요.'
      : '흉터가 없다는 뜻은 아니에요. 조명과 초점을 확인한 뒤 다른 사진으로 다시 살펴볼 수 있어요.';
  }
  lesionSelect.disabled = !count;
  renderLesion(result.lesions[0]);
  draw();
  renderRecommendations();
  showStep(3, true);
}

async function runAnalysis() {
  if (!currentFile || !consent.checked || operation || readingPhoto || !form.reportValidity()) return;
  const controller = new AbortController();
  operation = controller;
  analysisPhase = 0;
  const token = revision;
  const previousResult = cobaltService ? currentResult : undefined;
  const previousSelection = lesionSelect.value;
  let succeeded = false;
  inputs.disabled = true;
  cancel.disabled = false;
  cancel.hidden = false;
  progress.hidden = false;
  progress.textContent = '분석을 준비하고 있어요. 처음에는 모델을 내려받는 시간이 필요합니다.';
  start.textContent = '분석 중…';
  form.setAttribute('aria-busy', 'true');
  currentResult = undefined;
  currentRecommendation = undefined;
  clearExplanation();
  results.hidden = true;
  recommendationSection.hidden = true;
  error.textContent = '';
  syncControls();
  draw();
  if (cobaltService) element('feedback').scrollIntoView({ block: 'start', behavior: 'instant' });
  try {
    const result = await analyzeImage(currentFile, {
      conf: Number(confidence.value), signal: controller.signal,
      onProgress: ({ stage, loaded, total }) => {
        if (operation !== controller || controller.signal.aborted || token !== revision) return;
        const messages = { download: '모델 다운로드 중', load: '모델 준비 중', detect: '흉터 위치 검출 중', classify: '흉터 유형 분류 중' };
        const amount = total ? stage === 'download'
          ? ` ${((loaded ?? 0) / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)}MiB`
          : ` ${loaded ?? 0} / ${total}개` : '';
        progress.textContent = `${messages[stage]}${amount}`;
        analysisPhase = stage === 'detect' ? 1 : stage === 'classify' ? 2 : 0;
        syncJourneyUX();
        downloadProgress.hidden = !total;
        if (total) { downloadProgress.max = total; downloadProgress.value = loaded ?? 0; }
      },
    });
    if (controller.signal.aborted || token !== revision) return;
    renderResult(result);
    succeeded = true;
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
      if (!succeeded && previousResult && token === revision) {
        // Restore the same photo's last successful result without leaving the input screen.
        const destination = activeStep;
        renderResult(previousResult);
        lesionSelect.value = previousSelection;
        renderLesion(previousResult.lesions[Number(previousSelection)]);
        draw();
        showStep(destination, true);
        progress.textContent = controller.signal.aborted
          ? '재분석을 취소했어요. 이전 결과는 그대로 남아 있어요.'
          : '이전 분석 결과를 유지했어요. 다시 시도하거나 이전 결과를 확인할 수 있어요.';
      }
      inputs.disabled = false;
      cancel.disabled = true;
      cancel.hidden = true;
      start.textContent = '이 사진 분석하기';
      form.removeAttribute('aria-busy');
      downloadProgress.hidden = true;
      if (token !== revision) progress.textContent = '';
      syncControls();
    }
  }
}
form.addEventListener('submit', (event) => { event.preventDefault(); void runAnalysis(); });
start.addEventListener('click', () => { void runAnalysis(); });
form.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target === confidence && !event.isComposing) {
    event.preventDefault(); void runAnalysis();
  }
});

consent.addEventListener('change', () => {
  if (!consent.checked && enhancedUX && currentFile) {
    consent.checked = true;
    confirmDiscard(() => { consent.checked = false; reset(); syncControls(); }, consent);
  } else {
    if (!consent.checked) reset();
    syncControls();
  }
});
element('begin').addEventListener('click', () => showStep(2));
element('back-consent').addEventListener('click', () => showStep(1));
viewRecommendations.addEventListener('click', () => showStep(4));
element('view-prices').addEventListener('click', () => showStep(5));
element('back-results').addEventListener('click', () => showStep(3));
element('back-recommendations').addEventListener('click', () => showStep(4));
element('choose-another').addEventListener('click', () => showStep(2));
element('prices-new-photo').addEventListener('click', requestReset);
explainButton.addEventListener('click', () => { void explainRecommendation(); });
photo.addEventListener('change', () => { const file = photo.files?.[0]; photo.value = ''; void selectFile(file); });
camera.addEventListener('change', () => { const file = camera.files?.[0]; camera.value = ''; void selectFile(file); });
cameraButton.addEventListener('click', () => camera.click());
element('reset').addEventListener('click', requestReset);
cancel.addEventListener('click', () => { operation?.abort(); cancel.disabled = true; progress.textContent = '진행 중인 연산이 끝나면 취소합니다.'; });
region.addEventListener('change', () => { clearExplanation(); renderRecommendations(); });
lesionSelect.addEventListener('change', () => { renderLesion(currentResult?.lesions[Number(lesionSelect.value)]); draw(); });
element('show-boxes').addEventListener('change', draw);
preview.addEventListener('click', (event) => {
  if (!currentImage || !currentResult || activeStep !== 3 || !element<HTMLInputElement>('show-boxes').checked) return;
  const rect = preview.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width * currentImage.width;
  const y = (event.clientY - rect.top) / rect.height * currentImage.height;
  const matches = currentResult.lesions.map((lesion, index) => ({ lesion, index }))
    .filter(({ lesion: { box: [x1, y1, x2, y2] } }) => x >= x1 && x <= x2 && y >= y1 && y <= y2)
    .sort((a, b) => (a.lesion.box[2] - a.lesion.box[0]) * (a.lesion.box[3] - a.lesion.box[1])
      - (b.lesion.box[2] - b.lesion.box[0]) * (b.lesion.box[3] - b.lesion.box[1]));
  if (!matches.length) return;
  lesionSelect.value = String(matches[0].index);
  lesionSelect.dispatchEvent(new Event('change'));
});
document.querySelectorAll<HTMLButtonElement>('[data-step-go]').forEach((button) => {
  button.addEventListener('click', () => showStep(Number(button.dataset.stepGo) as Step));
});
const dropZone = element('drop-zone');
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (consent.checked && !operation) dropZone.classList.add('is-dragging');
});
dropZone.addEventListener('dragleave', (event) => {
  if (!dropZone.contains(event.relatedTarget as Node | null)) dropZone.classList.remove('is-dragging');
});
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('is-dragging');
  if (!consent.checked || operation) return;
  if (event.dataTransfer?.files.length !== 1) {
    error.textContent = '사진을 한 장만 선택해 주세요.';
    syncJourneyUX();
    return;
  }
  void selectFile(event.dataTransfer.files[0]);
});
const helpDialog = element<HTMLDialogElement>('help-dialog');
element('help-open').addEventListener('click', () => helpDialog.showModal());
element('help-close').addEventListener('click', () => helpDialog.close());
helpDialog.addEventListener('click', (event) => {
  if (event.target !== helpDialog) return;
  const rect = helpDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) helpDialog.close();
});
helpDialog.addEventListener('close', () => element('help-open').focus());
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
async function loadModelInfo() {
const retry = document.getElementById('cb-model-retry') as HTMLButtonElement | null;
if (retry) { retry.disabled = true; retry.hidden = true; }
await getModelInfo().then((info) => {
  const mib = ((info.detector.size + info.classifier.size) / 1024 / 1024).toFixed(1);
  element('model-info').textContent = `처음 이용할 때 모델 약 ${mib}MiB를 내려받아요. 기기에 보관한 모델은 다음 분석에서 다시 사용할 수 있어요.`;
}).catch((reason) => {
  element('model-info').textContent = cobaltService
    ? '분석 모델 정보를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 다시 불러와 주세요.'
    : reason instanceof Error ? reason.message : '모델 정보를 확인하지 못했습니다.';
  if (retry) retry.hidden = false;
});
if (retry) retry.disabled = false;
}
document.getElementById('cb-model-retry')?.addEventListener('click', () => void loadModelInfo());
document.getElementById('cb-previous-result')?.addEventListener('click', () => showStep(3));
if (cobaltService) compactCobalt.addEventListener('change', syncJourneyUX);
void loadModelInfo();
syncControls();
showStep(1);
