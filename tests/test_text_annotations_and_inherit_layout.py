"""Tests for text_annotations validation/rendering/idempotency and inherit_layout_spec_path passthrough."""
from __future__ import annotations

from pathlib import Path

import matplotlib.pyplot as plt

from gis_agent.adapters.stubs import WorkspaceContext
from gis_agent.integrations.plotting.layout_spec import (
    apply_layout_overrides_to_figure,
    default_layout_spec,
    validate_layout_spec,
)
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.workspace_service import WorkspaceService


def test_text_annotations_default_validate_and_idempotent_render() -> None:
    # Legacy spec without text_annotations defaults to []
    spec = default_layout_spec()
    assert spec["elements"]["text_annotations"] == []
    legacy = dict(spec)
    legacy["elements"] = {k: v for k, v in spec["elements"].items() if k != "text_annotations"}
    validated = validate_layout_spec(legacy)
    assert validated["elements"]["text_annotations"] == []

    # Add two text annotations (one visible with white_soft bg, one hidden)
    spec["elements"]["text_annotations"] = [
        {
            "id": "note_1",
            "text": "Study Area A\n2025",
            "bbox": [0.2, 0.4, 0.5, 0.55],
            "visible": True,
            "fontsize": 13,
            "font_family": "times",
            "color": "#b52a24",
            "bold": True,
            "italic": True,
            "align": "left",
            "bg_mode": "white_soft",
        },
        {
            "id": "note_hidden",
            "text": "Hidden",
            "bbox": [0.1, 0.1, 0.3, 0.2],
            "visible": False,
        },
    ]
    checked = validate_layout_spec(spec)
    assert len(checked["elements"]["text_annotations"]) == 2
    assert checked["elements"]["text_annotations"][0]["font_family"] == "times"
    assert checked["elements"]["text_annotations"][0]["bg_mode"] == "white_soft"

    fig = plt.figure(figsize=(6, 4))
    try:
        apply_layout_overrides_to_figure(fig, checked)
        ann_texts = [t for t in fig.texts if (t.get_gid() or "").startswith("text_annotation:")]
        assert len(ann_texts) == 1
        assert ann_texts[0].get_text() == "Study Area A\n2025"
        assert ann_texts[0].get_fontweight() == "bold"
        assert ann_texts[0].get_fontstyle() == "italic"
        assert ann_texts[0].get_bbox_patch() is not None

        # Applying again must be idempotent (no duplicate texts)
        apply_layout_overrides_to_figure(fig, checked)
        ann_texts_2 = [t for t in fig.texts if (t.get_gid() or "").startswith("text_annotation:")]
        assert len(ann_texts_2) == 1
    finally:
        plt.close(fig)


def test_workspace_context_inherit_layout_spec_path_passthrough(tmp_path: Path) -> None:
    project = tmp_path / "workspace"
    project.mkdir()
    spec_file = project / "layout_spec.json"
    spec_file.write_text("{}", encoding="utf-8")

    ctx = WorkspaceContext(inherit_layout_spec_path=str(spec_file))
    assert ctx.to_dict()["inherit_layout_spec_path"] == str(spec_file)

    ws = WorkspaceService(project, settings_path=tmp_path / "settings.json")
    mgr = SessionManager(ws, FigureService())
    built = mgr._build_workspace_context({"inherit_layout_spec_path": str(spec_file)}, output_dir=project)
    assert built.inherit_layout_spec_path == str(spec_file.resolve())
