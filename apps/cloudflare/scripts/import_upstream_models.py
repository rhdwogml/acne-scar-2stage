"""Import the pinned, browser-ready upstream ONNX models into Cloudflare assets.

Run without arguments to download the pinned files, or pass --source-dir with a
checkout of the upstream repository. Model and metadata SHA256 values are checked
before the deployment manifest is replaced. Existing model chunks are retained.
"""

import argparse
import hashlib
import json
import shutil
import tempfile
import urllib.request
from pathlib import Path

from export_models import model_asset, sha256


REPOSITORY = "https://github.com/rhdwogml/acne-scar-2stage"
BRANCH = "model/onnx-export"
COMMIT = "34d9fa0fff4c062e8b35a87a78449628bc3fb32a"
FILES = {
    "yolo11n_scar.onnx": "65a34d8a7ae90884f705d2ef5aa25ea152eaab5082f49120c2852b8cf990bf66",
    "vit_cbam_scar.int8.onnx": "1cb138f8af694a12cb89ace6dbc5fd4e12053681163447a4f99641d7ba051fe7",
    "meta.json": "ef8efc8f99b442d5a3a4bd7a65089eb233284105a84a2a6d9b29dabdc4734653",
}
WEIGHT_HASHES = {
    "yolo11n_scar.pt": "1c57a5159b6fb6ed70920803a018b2fd34aab3b66ca488d777c8a24a649df3c2",
    "vit_cbam_scar.pt": "d70bafd576270cefe07635b20263587f7b65a6c15b907f317614738ce2961dad",
}


def import_models(source, output, url_prefix):
    for filename, expected in FILES.items():
        path = source / filename
        # Git checkouts on Windows may convert JSON newlines to CRLF.
        actual = sha256(path)
        if filename == "meta.json":
            actual = hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        if actual != expected:
            raise ValueError(f"SHA256 mismatch for {filename}: {actual}")

    meta = json.loads((source / "meta.json").read_text(encoding="utf8"))
    if meta["stage2_model"] != "vit_cbam":
        raise ValueError("Unexpected stage-2 model in upstream metadata")
    labels = meta["labels"]
    output.mkdir(parents=True, exist_ok=True)
    manifest = {
        "source": {
            "repository": REPOSITORY, "branch": BRANCH, "commit": COMMIT,
            "weights": WEIGHT_HASHES,
            "metadata_file": "models/meta.json", "metadata_sha256": FILES["meta.json"],
        },
        "stage2_model": meta["stage2_model"],
        "detector": {
            **model_asset(source / meta["yolo"]["file"], output, url_prefix),
            "source_file": f"models/{meta['yolo']['file']}", "precision": "fp32",
            "input_name": "images", "output_name": "output0",
            "classes": [labels.get(name, name) for name in meta["yolo"]["names"]],
            "imgsz": meta["yolo"]["size"], "stride": meta["yolo"]["stride"],
            "iou": meta["yolo"]["iou"], "max_det": meta["yolo"]["max_det"],
        },
        "classifier": {
            **model_asset(source / meta["stage2"]["file"], output, url_prefix),
            "source_file": f"models/{meta['stage2']['file']}", "precision": "int8",
            "input_name": "input", "output_name": "logits", "dynamic_batch": True,
            "classes": [labels[name] for name in meta["stage2"]["classes"]],
            "input_size": meta["stage2"]["size"], "resize": "stretch", "output": "logits",
            "mean": meta["stage2"]["mean"], "std": meta["stage2"]["std"],
        },
    }
    temporary_manifest = output / "manifest.json.tmp"
    temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    temporary_manifest.replace(output / "manifest.json")
    print(json.dumps({
        "source_commit": COMMIT, "precision": "int8",
        "total_model_bytes": manifest["detector"]["size"] + manifest["classifier"]["size"],
        "chunks": len(manifest["detector"]["chunks"]) + len(manifest["classifier"]["chunks"]),
        "manifest": str(output / "manifest.json"),
    }, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, help="Upstream checkout containing models/")
    parser.add_argument("--output-dir", type=Path, default=Path("public/models"))
    parser.add_argument("--url-prefix", default="/models")
    args = parser.parse_args()
    if args.source_dir:
        import_models(args.source_dir.resolve() / "models", args.output_dir.resolve(), args.url_prefix)
        return
    with tempfile.TemporaryDirectory(prefix="painkiller-upstream-onnx-") as temporary:
        source = Path(temporary)
        for filename in FILES:
            url = f"https://raw.githubusercontent.com/rhdwogml/acne-scar-2stage/{COMMIT}/models/{filename}"
            request = urllib.request.Request(url, headers={"User-Agent": "PainKiller-Model-Importer"})
            with urllib.request.urlopen(request, timeout=120) as response, (source / filename).open("wb") as destination:
                shutil.copyfileobj(response, destination)
        import_models(source, args.output_dir.resolve(), args.url_prefix)


if __name__ == "__main__":
    main()
