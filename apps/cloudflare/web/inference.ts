import { createInference } from '../source/inference/browser';
import type { InferenceOptions, InferenceResult } from '../source/contract/types';
import { mergeOverlaps } from './overlap';
import { serviceUrl } from './service';
import { assertSkinPhoto, dropNonSkinLesions, readSkinMask } from './skin-guard';

interface ModelChunk {
  url: string;
  size: number;
  sha256: string;
}

interface ModelAsset {
  chunks: ModelChunk[];
  size: number;
  sha256: string;
}

export interface ModelInfo {
  source: { repository: string; commit: string };
  stage2_model: 'vit_cbam' | 'resnet50';
  detector: ModelAsset;
  classifier: ModelAsset & { precision?: 'fp32' | 'int8' };
}

export interface AnalyzeOptions extends InferenceOptions {
  signal?: AbortSignal;
}

let runnerPromise: Promise<ReturnType<typeof createInference>> | undefined;

export async function getModelInfo(): Promise<ModelInfo> {
  const response = await fetch(serviceUrl('/models/manifest.json'), { cache: 'no-store' });
  if (!response.ok) throw new Error('모델 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
  const info = await response.json() as ModelInfo;
  if (!info.source?.commit || !info.detector?.size || !info.classifier?.size) {
    throw new Error('배포된 모델 정보가 올바르지 않습니다.');
  }
  return info;
}

function getRunner() {
  runnerPromise ??= getModelInfo().then((info) => createInference({
    baseUrl: serviceUrl('/models'),
    wasmPaths: new URL('runtime/', new URL(import.meta.env.BASE_URL, location.href)).href,
    cacheName: `painkiller-official-${info.source.commit}`,
  })).catch((reason) => {
    runnerPromise = undefined;
    throw reason;
  });
  return runnerPromise;
}

export async function analyzeImage(file: Blob, options: AnalyzeOptions = {}): Promise<InferenceResult> {
  options.signal?.throwIfAborted();
  // 피부가 아닌 사진은 모델을 받거나 돌리기 전에 거른다.
  const skin = await readSkinMask(file);
  if (skin) assertSkinPhoto(skin);
  options.signal?.throwIfAborted();
  const run = await getRunner();
  options.signal?.throwIfAborted();
  const result = await run(file, {
    conf: options.conf,
    onProgress: (progress) => {
      options.signal?.throwIfAborted();
      options.onProgress?.(progress);
    },
  });
  options.signal?.throwIfAborted();
  // 피부색이 부족한 큰 상자를 지운 뒤, 겹쳐 잡힌 후보를 정리한다.
  return mergeOverlaps(skin ? dropNonSkinLesions(result, skin) : result);
}
