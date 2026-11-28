"""collect_val.py의 라벨 읽기 테스트 (모델 없이 돈다).

    python -m unittest validate/test_collect_val.py
"""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect_val import find_split, gt_counts, norm_class, read_names  # noqa: E402


class CollectValTest(unittest.TestCase):
    def test_norm_class(self):
        for raw, want in [("Boxcar Scar", "Boxcar"), ("ice pick Scar", "Ice pick"), ("Ice_Pick", "Ice pick"),
                          ("Rolling Scar", "Rolling"), ("Hypertrophic Scar", "Hypertrophic/Keloid"), ("keloid", "Hypertrophic/Keloid"),
                          ("Normal Skin", "Normal"), ("acne", None)]:
            self.assertEqual(norm_class(raw), want, raw)

    def test_yolo_layout(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "valid" / "images").mkdir(parents=True)
            (d / "valid" / "labels").mkdir(parents=True)
            (d / "data.yaml").write_text("names: ['Boxcar Scar', 'Hypertrophic Scar', 'Rolling Scar', 'ice pick Scar']\n", encoding="utf-8")
            lab = d / "valid" / "labels" / "a.txt"
            lab.write_text("0 0.5 0.5 0.1 0.1\n3 0.2 0.2 0.1 0.1\n3 0.3 0.3 0.1 0.1\n\n", encoding="utf-8")

            img_dir, lab_dir = find_split(d, "val")
            self.assertEqual(lab_dir, d / "valid" / "labels")
            names = read_names(d)
            self.assertEqual(gt_counts(lab, names), {"Boxcar": 1, "Ice pick": 2})
            self.assertEqual(gt_counts(lab_dir / "없음.txt", names), {})

    def test_names_dict(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "data.yaml").write_text("names:\n  0: Rolling Scar\n  1: Normal Skin\n", encoding="utf-8")
            self.assertEqual(read_names(d), {0: "Rolling Scar", 1: "Normal Skin"})


if __name__ == "__main__":
    unittest.main()
