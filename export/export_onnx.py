"""가중치(.pt)를 브라우저용 ONNX 로 바꾼다.

    python export/export_onnx.py

만드는 파일 (models/)
  yolo11n_scar.onnx         1단계 탐지. 입력 images [1,3,높이,너비] (32의 배수, 긴 변 640), 출력 output0 [1,4+클래스수,후보수]
                            크기를 고정하지 않은 것은 Python 의 YOLO.predict 와 같은 전처리를 쓰기 위해서다. NMS 는 브라우저 코드에서 한다
  vit_cbam_scar.int8.onnx   2단계 분류, 동적 양자화(INT8). 입력 input [N,3,224,224], 출력 logits [N,5]
  vit_cbam_scar.fp32.onnx   양자화 전 원본(약 344MB). GitHub 100MB 제한 때문에 올리지 않는다(.gitignore)
  meta.json                 클래스 이름·순서, 전처리 값. 브라우저 코드가 읽는다
"""
import json
import shutil
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scar_pipeline.model import IMG_SIZE, build_stage2          # noqa: E402
from scar_pipeline.pipeline import LABELS, LABELS_KO, STAGE2_WEIGHTS, VIT_CLASSES, YOLO_WEIGHT, _check_weight   # noqa: E402

OUT = ROOT / "models"
OPSET = 17
YOLO_SIZE = 640


def export_yolo():
    from ultralytics import YOLO

    _check_weight(YOLO_WEIGHT)
    model = YOLO(str(YOLO_WEIGHT))
    made = Path(model.export(format="onnx", imgsz=YOLO_SIZE, opset=OPSET, simplify=True, dynamic=True, nms=False))
    dst = OUT / "yolo11n_scar.onnx"
    shutil.move(str(made), str(dst))
    return dst, [model.names[i] for i in sorted(model.names)], int(model.model.stride.max())


def export_stage2(name="vit_cbam"):
    weight = STAGE2_WEIGHTS[name]
    _check_weight(weight)
    model = build_stage2(name, num_classes=len(VIT_CLASSES))
    model.load_state_dict(torch.load(str(weight), map_location="cpu", weights_only=True))
    model.eval()
    fp32 = OUT / f"{name}_scar.fp32.onnx"
    torch.onnx.export(
        model, torch.randn(2, 3, IMG_SIZE, IMG_SIZE), str(fp32),
        input_names=["input"], output_names=["logits"],
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=OPSET, do_constant_folding=True, dynamo=False,
    )
    return fp32


def quantize(fp32):
    """가중치를 8비트 정수로 바꾼다(동적 양자화). 크기가 약 1/4 이 된다.

    행렬곱(MatMul, Gemm)만 바꾼다. 합성곱까지 바꾸면 ConvInteger 연산이 생기는데
    ONNX Runtime Web 의 WebGPU 쪽이 지원하지 않는다. ViT 는 가중치 대부분이 행렬곱에 있다.
    """
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from onnxruntime.quantization.shape_inference import quant_pre_process

    prep = fp32.with_name(fp32.name.replace(".fp32.", ".prep."))
    quant_pre_process(str(fp32), str(prep), skip_symbolic_shape=True)
    int8 = fp32.with_name(fp32.name.replace(".fp32.", ".int8."))
    quantize_dynamic(str(prep), str(int8), weight_type=QuantType.QUInt8, op_types_to_quantize=["MatMul", "Gemm"])
    prep.unlink()
    return int8


def main():
    OUT.mkdir(exist_ok=True)
    stage2 = "vit_cbam"
    yolo, yolo_names, model_stride = export_yolo()
    fp32 = export_stage2(stage2)
    int8 = quantize(fp32)
    meta = {
        "stage2_model": stage2,
        "yolo": {"file": yolo.name, "size": YOLO_SIZE, "stride": int(model_stride), "names": yolo_names, "iou": 0.7, "max_det": 300, "pad_value": 114},
        "stage2": {
            "file": int8.name, "size": IMG_SIZE,
            "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225],
            "classes": VIT_CLASSES,
        },
        "labels": LABELS,
        "labels_ko": LABELS_KO,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for p in (yolo, fp32, int8):
        print(f"{p.name:28s} {p.stat().st_size / 1e6:8.1f} MB")


if __name__ == "__main__":
    main()
