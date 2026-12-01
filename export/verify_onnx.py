"""ONNX 변환과 양자화가 결과를 바꾸지 않았는지 확인한다.

    python export/verify_onnx.py --data <분류 테스트 폴더> [--image <얼굴 사진>] [--dump <폴더>]

  --data   유형별 하위 폴더가 있는 크롭 이미지 폴더 (학습 때 쓴 ImageFolder 구조의 Test)
           같은 이미지를 PyTorch, ONNX(FP32), ONNX(INT8) 에 넣어 확률 차이, 정확도, macro-F1 을 비교한다.
  --image  사진 한 장(폴더를 주면 첫 장)으로 1단계 YOLO 의 PyTorch 출력과 ONNX 출력을 비교한다.
  --dump   --image 의 사진(폴더면 앞에서 --limit 장)마다 픽셀(RGBA)과 Python 파이프라인 결과를 이 폴더에 저장한다.
           inference/node-check.ts 가 읽어서 브라우저용 코드의 결과와 비교한다. 사진이 들어 있으니 올리지 않는다.

결과는 화면에 찍고 export/verify_result.json 에 저장한다.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from PIL import Image
from sklearn.metrics import accuracy_score, f1_score
from torchvision import datasets, transforms

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scar_pipeline import ScarPipeline                                   # noqa: E402
from scar_pipeline.model import IMG_SIZE, build_stage2                   # noqa: E402
from scar_pipeline.pipeline import STAGE2_WEIGHTS, VIT_CLASSES           # noqa: E402

MODELS = ROOT / "models"


def softmax(x):
    e = np.exp(x - x.max(axis=1, keepdims=True))
    return e / e.sum(axis=1, keepdims=True)


def verify_stage2(data_dir, name="vit_cbam", batch=16):
    tf = transforms.Compose([
        transforms.Resize((IMG_SIZE, IMG_SIZE)),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    ds = datasets.ImageFolder(str(data_dir), transform=tf)
    if ds.classes != VIT_CLASSES:
        raise SystemExit(f"폴더 이름이 학습 때와 다릅니다: {ds.classes}")
    loader = torch.utils.data.DataLoader(ds, batch_size=batch)

    model = build_stage2(name, num_classes=len(VIT_CLASSES))
    model.load_state_dict(torch.load(str(STAGE2_WEIGHTS[name]), map_location="cpu", weights_only=True))
    model.eval()
    sessions = {
        "onnx_fp32": ort.InferenceSession(str(MODELS / f"{name}_scar.fp32.onnx"), providers=["CPUExecutionProvider"]),
        "onnx_int8": ort.InferenceSession(str(MODELS / f"{name}_scar.int8.onnx"), providers=["CPUExecutionProvider"]),
    }
    probs = {"pytorch": [], "onnx_fp32": [], "onnx_int8": []}
    secs = {k: 0.0 for k in probs}
    labels = []
    for x, y in loader:
        labels += y.tolist()
        t = time.perf_counter()
        with torch.no_grad():
            probs["pytorch"].append(softmax(model(x).numpy()))
        secs["pytorch"] += time.perf_counter() - t
        for key, sess in sessions.items():
            t = time.perf_counter()
            probs[key].append(softmax(sess.run(None, {"input": x.numpy()})[0]))
            secs[key] += time.perf_counter() - t

    labels = np.array(labels)
    ref = np.concatenate(probs["pytorch"])
    out = {"n_images": len(labels), "classes": VIT_CLASSES, "models": {}}
    for key in probs:
        p = np.concatenate(probs[key])
        pred = p.argmax(1)
        size = STAGE2_WEIGHTS[name] if key == "pytorch" else MODELS / f"{name}_scar.{key[-4:]}.onnx"
        out["models"][key] = {
            "file_mb": round(size.stat().st_size / 1e6, 1),
            "accuracy": round(float(accuracy_score(labels, pred)), 4),
            "macro_f1": round(float(f1_score(labels, pred, average="macro")), 4),
            "f1_per_class": [round(float(v), 4) for v in f1_score(labels, pred, average=None)],
            "max_prob_diff_vs_pytorch": round(float(np.abs(p - ref).max()), 6),
            "mean_prob_diff_vs_pytorch": round(float(np.abs(p - ref).mean()), 6),
            "pred_changed_vs_pytorch": int((pred != ref.argmax(1)).sum()),
            "ms_per_image_cpu": round(secs[key] / len(labels) * 1000, 1),
        }
    return out


def verify_yolo(image_path):
    """같은 입력을 PyTorch 모델과 ONNX 모델에 넣어 원시 출력을 비교한다."""
    from ultralytics import YOLO
    from ultralytics.data.augment import LetterBox

    im = np.asarray(Image.open(image_path).convert("RGB"))
    lb = LetterBox((640, 640), auto=True, stride=32)(image=im[:, :, ::-1])[:, :, ::-1]
    x = np.ascontiguousarray(lb.transpose(2, 0, 1)[None], dtype=np.float32) / 255
    net = YOLO(str(ROOT / "weights" / "yolo11n_scar.pt")).model.eval()
    with torch.no_grad():
        ref = net(torch.from_numpy(x))
    ref = (ref[0] if isinstance(ref, (list, tuple)) else ref).numpy()
    got = ort.InferenceSession(str(MODELS / "yolo11n_scar.onnx"), providers=["CPUExecutionProvider"]).run(None, {"images": x})[0]
    return {
        "output_shape": list(got.shape),
        "max_box_diff_px": round(float(np.abs(got[:, :4] - ref[:, :4]).max()), 5),
        "max_score_diff": round(float(np.abs(got[:, 4:] - ref[:, 4:]).max()), 7),
    }


def dump_cases(image_path, out_dir, limit):
    """사진(또는 사진 폴더)마다 case_번호/ 폴더에 image.rgba 와 python.json 을 쓴다."""
    src = Path(image_path)
    files = sorted(p for p in src.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))[:limit] if src.is_dir() else [src]
    pipe = ScarPipeline(stage2="vit_cbam", device="cpu")
    total = 0
    for i, f in enumerate(files):
        case = Path(out_dir) / f"case_{i:02d}"
        case.mkdir(parents=True, exist_ok=True)
        im = Image.open(f).convert("RGB")
        (case / "image.rgba").write_bytes(im.convert("RGBA").tobytes())
        result = pipe.predict(im)
        (case / "python.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        total += result["summary"]["n_lesions"]
    return {"n_images": len(files), "n_lesions": total}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data")
    ap.add_argument("--image")
    ap.add_argument("--dump")
    ap.add_argument("--limit", type=int, default=20)
    args = ap.parse_args()
    result = {}
    if args.data:
        result["stage2"] = verify_stage2(args.data)
    if args.image:
        src = Path(args.image)
        first = sorted(p for p in src.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))[0] if src.is_dir() else src
        result["yolo"] = verify_yolo(first)
        if args.dump:
            print("dump:", dump_cases(args.image, args.dump, args.limit))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if result:
        (ROOT / "export" / "verify_result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
