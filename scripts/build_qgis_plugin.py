"""Package plugins/qgis_plugin/opengis_agent into a QGIS-installable ZIP archive."""
from __future__ import annotations

import json
from pathlib import Path
import zipfile

REPO_ROOT = Path(__file__).resolve().parents[1]
PLUGIN_SRC = REPO_ROOT / "plugins" / "qgis_plugin" / "opengis_agent"
DIST_DIR = REPO_ROOT / "dist"
OUT_ZIP = DIST_DIR / "opengis_agent_qgis_plugin_v9.2.2.zip"


def build_qgis_zip() -> dict[str, object]:
    if not PLUGIN_SRC.is_dir():
        raise FileNotFoundError(f"QGIS plugin directory not found: {PLUGIN_SRC}")
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    entries: list[str] = []
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(PLUGIN_SRC.rglob("*")):
            if not path.is_file():
                continue
            if "__pycache__" in path.parts or path.suffix.lower() in {".pyc", ".pyo"}:
                continue
            arcname = f"opengis_agent/{path.relative_to(PLUGIN_SRC).as_posix()}"
            zf.write(path, arcname=arcname)
            entries.append(arcname)
    return {
        "ok": OUT_ZIP.is_file() and OUT_ZIP.stat().st_size > 0,
        "zip_path": str(OUT_ZIP),
        "bytes": OUT_ZIP.stat().st_size if OUT_ZIP.is_file() else 0,
        "entries": entries,
    }


if __name__ == "__main__":
    print(json.dumps(build_qgis_zip(), ensure_ascii=False, indent=2))
