"""Export the upstream trained checkpoints into Cloudflare-sized browser assets.

Pass --source-dir pointing to a full Git LFS checkout of acne-scar-2stage.
The source repo's auto stage-2 selection and class order are preserved.
"""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def sha256(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def model_asset(path, output, url_prefix):
    digest = sha256(path)
    chunks = []
    # Cloudflare's static asset limit is 25 MiB per file.
    with path.open("rb") as stream:
        index = 0
        while block := stream.read(24 * 1024 * 1024):
            name = f"{path.stem}-{digest[:12]}-{index:03}.bin"
            (output / name).write_bytes(block)
            chunks.append({
                "url": f"{url_prefix.rstrip('/')}/{name}",
                "size": len(block),
                "sha256": hashlib.sha256(block).hexdigest(),
            })
            index += 1
    return {"size": path.stat().st_size, "sha256": digest, "chunks": chunks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("public/models"))
    parser.add_argument("--work-dir", type=Path)
    parser.add_argument("--url-prefix", default="/models")
    args = parser.parse_args()
    source = args.source_dir.resolve()
    output = args.output_dir.resolve()
    work = args.work_dir or Path(tempfile.mkdtemp(prefix="painkiller-export-"))
    work.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(source))

    import torch
    from scar_pipeline.model import build_stage2
    from scar_pipeline.pipeline import LABELS, STAGE2_WEIGHTS, VIT_CLASSES
    from ultralytics import YOLO

    torch.set_num_threads(4)
    torch.backends.mha.set_fastpath_enabled(False)
    stage2 = "resnet50" if STAGE2_WEIGHTS["resnet50"].exists() and STAGE2_WEIGHTS["resnet50"].stat().st_size >= 1024 else "vit_cbam"
    detector_weight = source / "weights/yolo11n_scar.pt"
    classifier_weight = STAGE2_WEIGHTS[stage2]
    for path in (detector_weight, classifier_weight):
        if not path.exists() or path.stat().st_size < 1024:
            raise SystemExit(f"Missing checkpoint or Git LFS pointer: {path}. Run git lfs pull.")

    detector = YOLO(str(detector_weight))
    detector_path = work / "yolo11n-scar.onnx"
    exported = detector.export(format="onnx", imgsz=640, batch=1, dynamic=True, nms=False, simplify=False, opset=17, device="cpu")
    shutil.copy2(exported, detector_path)

    classifier_path = work / f"{'vit-cbam' if stage2 == 'vit_cbam' else 'resnet50'}-scar-fp32.onnx"
    classifier = build_stage2(stage2, num_classes=len(VIT_CLASSES))
    classifier.load_state_dict(torch.load(classifier_weight, map_location="cpu", weights_only=True))
    classifier.eval()
    with torch.no_grad():
        torch.onnx.export(
            classifier, torch.zeros(1, 3, 224, 224), classifier_path,
            input_names=["images"], output_names=["logits"],
            opset_version=17, dynamo=False, do_constant_folding=True,
        )

    commit = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip()
    manifest = {
        "source": {
            "repository": "https://github.com/rhdwogml/acne-scar-2stage",
            "commit": commit,
            "weights": {path.name: sha256(path) for path in (detector_weight, classifier_weight)},
        },
        "stage2_model": stage2,
        "detector": {
            **model_asset(detector_path, output, args.url_prefix),
            "input_name": "images", "output_name": "output0",
            "classes": [LABELS.get(detector.names[index], detector.names[index]) for index in range(len(detector.names))],
            "imgsz": 640, "stride": 32, "iou": 0.7, "max_det": 300,
        },
        "classifier": {
            **model_asset(classifier_path, output, args.url_prefix),
            "input_name": "images", "output_name": "logits",
            "classes": [LABELS[label] for label in VIT_CLASSES],
            "input_size": 224, "resize": "stretch", "output": "logits",
            "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225],
        },
    }
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print(json.dumps({"stage2": stage2, "source_commit": commit, "detector_bytes": manifest["detector"]["size"], "classifier_bytes": manifest["classifier"]["size"], "manifest": str(output / "manifest.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
