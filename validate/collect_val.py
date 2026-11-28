"""θ·δ 검증 1단계: scar_final 검증 사진마다 2단계 파이프라인을 한 번씩 돌려 결과를 저장한다.

    python validate/collect_val.py --data C:\\path\\to\\scar_final
    → outputs/val_results.jsonl (한 줄에 사진 하나: 정답 유형 개수 + predict() 결과)

모델을 한 번만 돌려 두면, θ·δ 값을 바꿔 보는 2단계(validate/sweep.ts)는 몇 초 만에 끝난다.

데이터 폴더는 YOLO 형식이다. 아래 둘 중 하나면 된다.
    scar_final/images/val/*.jpg + scar_final/labels/val/*.txt
    scar_final/valid/images/*.jpg + scar_final/valid/labels/*.txt
라벨 한 줄은 "클래스번호 cx cy w h"이고, 클래스 이름은 data.yaml의 names(없으면 YOLO 가중치의 names)를 쓴다.
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
TYPES = ["Boxcar", "Ice pick", "Rolling", "Hypertrophic/Keloid", "Normal"]


def norm_class(name):
    """데이터셋마다 다른 클래스 이름을 계약의 이름으로 바꾼다. 모르는 이름이면 None."""
    n = str(name).lower().replace("_", " ").replace("-", " ")
    if "box" in n:
        return "Boxcar"
    if "ice" in n:
        return "Ice pick"
    if "roll" in n:
        return "Rolling"
    if "hyper" in n or "keloid" in n:
        return "Hypertrophic/Keloid"
    if "normal" in n:
        return "Normal"
    return None


def read_names(data_dir):
    """data.yaml의 names. list와 {번호: 이름} 둘 다 받는다. 파일이 없으면 None."""
    y = data_dir / "data.yaml"
    if not y.exists():
        return None
    import yaml

    names = yaml.safe_load(y.read_text(encoding="utf-8")).get("names")
    if isinstance(names, dict):
        return {int(k): v for k, v in names.items()}
    return dict(enumerate(names)) if names else None


def find_split(data_dir, split):
    """(사진 폴더, 라벨 폴더). val과 valid 둘 다 찾아본다."""
    for s in [split, "valid" if split == "val" else split]:
        for img, lab in [(data_dir / "images" / s, data_dir / "labels" / s), (data_dir / s / "images", data_dir / s / "labels")]:
            if img.is_dir() and lab.is_dir():
                return img, lab
    raise SystemExit(f"{data_dir} 에서 {split} 사진·라벨 폴더를 찾지 못했습니다 (images/{split}, labels/{split} 또는 {split}/images, {split}/labels)")


def gt_counts(label_file, names):
    """라벨 파일 하나 → {유형: 개수}. 라벨 파일이 없으면 흉터 0개로 본다."""
    counts = {}
    if not label_file.exists():
        return counts
    for line in label_file.read_text(encoding="utf-8").splitlines():
        parts = line.split()
        if not parts:
            continue
        t = norm_class(names.get(int(float(parts[0])), parts[0]))
        if t is None:
            raise SystemExit(f"{label_file}: 클래스 {parts[0]} 의 이름을 유형으로 바꾸지 못했습니다 (names={names})")
        counts[t] = counts.get(t, 0) + 1
    return counts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="scar_final 폴더 (YOLO 형식)")
    ap.add_argument("--split", default="val", help="val(기본) 또는 test")
    ap.add_argument("--out", default=str(ROOT / "outputs" / "val_results.jsonl"))
    ap.add_argument("--conf", type=float, default=0.25, help="1단계 탐지 임계값 (서비스와 같은 0.25)")
    ap.add_argument("--stage2", default="vit_cbam", choices=["vit_cbam", "resnet50"], help="서비스에 쓰는 2단계 모델 (기본 vit_cbam)")
    ap.add_argument("--device", default=None)
    args = ap.parse_args()

    from scar_pipeline import ScarPipeline

    data_dir = Path(args.data)
    img_dir, lab_dir = find_split(data_dir, args.split)
    pipe = ScarPipeline(stage2=args.stage2, device=args.device)
    names = read_names(data_dir) or dict(pipe.yolo.names)

    images = sorted(p for p in img_dir.iterdir() if p.suffix.lower() in IMAGE_EXT)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as f:
        for i, p in enumerate(images, 1):
            rec = {"image": p.name, "gt": gt_counts(lab_dir / f"{p.stem}.txt", names), "result": pipe.predict(p, conf=args.conf)}
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            if i % 20 == 0 or i == len(images):
                print(f"{i}/{len(images)}", flush=True)
    print(f"저장: {out}  (사진 {len(images)}장, 2단계 {args.stage2}, conf {args.conf})")


if __name__ == "__main__":
    main()
