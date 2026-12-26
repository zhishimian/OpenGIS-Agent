"""One-shot assisted cartography, with an isolated OpenAI-compatible transport."""
from dataclasses import replace
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from gis_agent.server import layout_review
from gis_agent.server.app import create_app
from gis_agent.server.figure_service import FigureService
from gis_agent.server.session_manager import SessionManager
from gis_agent.server.spatial_service import SpatialService
from gis_agent.server.workspace_service import WorkspaceService


@pytest.fixture
def offline_sheet(tmp_path, monkeypatch):
    ws = WorkspaceService(tmp_path, settings_path=tmp_path / "settings.json")
    cfg = ws.load_config()
    model = replace(cfg.model, model="layout-test", supports_images=True, image_tokens=1024,
                    base_url="http://127.0.0.1:1/v1")
    monkeypatch.setattr(ws, "load_config", lambda: replace(cfg, model=model))
    monkeypatch.setattr(ws, "resolve_api_key", lambda cfg: "offline")
    figures = FigureService()
    manager = SessionManager(ws, figures)
    sid = manager.create_session()["session_id"]
    client = TestClient(create_app(ws, manager, SpatialService(), figures, token="test"),
                        headers={"X-OpenGIS-Token": "test"})
    path = tmp_path / "private_filename.csv"
    path.write_text("lon,lat,private_field\n117.1,32.5,0\n117.2,32.8,20\n118.2,32.6,40\n117.8,32.7,80\n")
    layer = dict(name="private_name", path=str(path), kind="vector", mode="graduated", field="private_field",
                 breaks=[0, 20, 40, 80], palette=["#225533", "#22cc99", "#ffaa00"])
    body = dict(session_id=sid, layers=[layer], crs="EPSG:32650", title="private_title", first_pass="summary")
    requests = []
    response = {"edits": [{"id": "title", "fontsize": 16}], "note": "调整字号"}

    def handler(request):
        requests.append(json.loads(request.content))
        if response.get("error"):
            return httpx.Response(503, json={"error": {"message": "private_error"}})
        return httpx.Response(200, json={
            "object": "chat.completion", "id": "test", "created": 1, "model": model.model,
            "choices": [{"index": 0, "finish_reason": "stop", "message": {
                "role": "assistant", "content": json.dumps(response)}}],
            "usage": {"prompt_tokens": 210, "completion_tokens": 45, "total_tokens": 255}})

    monkeypatch.setattr(layout_review, "DefaultHttpxClient",
                        lambda **kw: httpx.Client(transport=httpx.MockTransport(handler)))
    return client, body, requests, response, figures, ws


def test_review_once_and_manual_replay(offline_sheet):
    client, body, requests, _, figures, _ = offline_sheet
    result = client.post("/api/figures/thematic", json=body)
    assert result.status_code == 200, result.text
    data = result.json()
    assert len(requests) == 1
    request = requests[0]
    assert "tools" not in request and "private_" not in json.dumps(request)
    assert request.get("max_tokens", request.get("max_completion_tokens")) <= 1024
    summary = json.loads(request["messages"][1]["content"])
    assert "title" in summary["items"] and "warnings" in summary
    assert data["layout_review"]["status"] == "applied", data
    assert data["layout_review"]["tokens"] == 255 and data["usage"]
    directory = Path(data["figure_dir"])
    assert "first_pass" not in json.loads((directory / "map_recipe.json").read_text())
    info = figures.get_layout(figure_dir=directory)
    spec = info["layout_spec"]
    assert spec["elements"]["title"]["fontsize"] == 16
    assert info["revisions"][0]["elements"]["title"]["fontsize"] != 16
    spec["elements"]["title"]["text"] = "Manual"
    replay = client.post("/api/figures/layout/render", json={"figure_dir": str(directory), "layout_spec": spec})
    assert replay.status_code == 200, replay.text
    assert len(requests) == 1
    assert figures.list_figures(directory)[0]["layout_review"] == data["layout_review"]
    assert replay.json()["revisions"][0]["elements"]["title"]["fontsize"] == 16


@pytest.mark.parametrize("case", ["invalid", "unavailable", "rejected", "unchanged"])
def test_review_preserves_draft(offline_sheet, monkeypatch, case):
    client, body, requests, response, figures, _ = offline_sheet
    if case == "invalid":
        response["edits"] = [{"id": "title", "center": [-1, 2], "code": "unexpected"}]
    elif case == "unavailable":
        response["error"] = True
    elif case == "rejected":
        monkeypatch.setattr(layout_review, "quality_regressed", lambda *_: True)
    else:
        response["edits"] = []
        body["first_pass"] = "preview"
    result = client.post("/api/figures/thematic", json=body)
    assert result.status_code == 200, result.text
    assert len(requests) == 1
    if case == "unchanged":
        assert requests[0]["messages"][1]["content"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert "private_error" not in result.text
    assert result.json()["layout_review"]["status"] == case, result.text
    directory = Path(result.json()["figure_dir"])
    info = figures.get_layout(figure_dir=directory)
    assert info["layout_spec"]["elements"]["title"]["fontsize"] != 16 and not info["revisions"]
    assert len(figures.list_figures(directory)) == 1
    assert all((directory / file).is_file() for file in ("map.png", "map.svg", "preview.png", "manifest.json"))


def test_review_requires_config_and_opt_in(offline_sheet, monkeypatch):
    client, body, requests, _, _, ws = offline_sheet
    cfg = ws.load_config()
    monkeypatch.setattr(ws, "load_config", lambda: replace(cfg, model=replace(cfg.model, supports_images=False)))
    assert client.post("/api/figures/thematic", json={**body, "first_pass": "preview"}).status_code == 400
    monkeypatch.setattr(ws, "resolve_api_key", lambda cfg: None)
    assert client.post("/api/figures/thematic", json=body).status_code == 400
    body.pop("first_pass")
    assert client.post("/api/figures/thematic", json=body).status_code == 200
    assert not requests


def test_review_detects_substituted_or_worsened_conflicts():
    def diag(pair="Title <-> Legend", gap=3.5, clipped=False):
        return {"layout_diagnostics": {"hygiene": {
            "text_overlap_warning": True, "text_overlaps": [pair], "clipped_text_warning": clipped,
            "component_crowding_warning": True, "crowded_components": [f"A <-> B ({gap}pt)"],
        }}}

    assert not layout_review.quality_regressed(diag(), diag(gap=4.0))
    assert layout_review.quality_regressed(diag(), diag(gap=1.0))
    assert layout_review.quality_regressed(diag(), diag(pair="Title <-> North"))
    assert layout_review.quality_regressed(diag(), diag(clipped=True))
    assert layout_review.quality_regressed(diag(), {})


def test_review_validates_each_movement_without_mutating_source():
    from gis_agent.integrations.plotting.layout_spec import default_elements

    elements = default_elements()
    elements["title"].update(text="Heading", bbox=[.4, .88, .6, .96], visible=True)
    elements["map_panels"] = [dict(id="main", bbox=[.1, .2, .9, .85], visible=True)]
    spec = layout_review.validate_layout_spec({"version": 1, "canvas": {}, "elements": elements})
    move = {"id": "title", "center": [.55, .93]}
    candidate = layout_review._apply(spec, layout_review._Proposal(edits=[move]))
    assert candidate["elements"]["title"]["bbox"] == [.45, .89, .65, .97]
    assert spec["elements"]["title"]["bbox"] == [.4, .88, .6, .96]
    for edits in ([move, move], [{**move, "center": [.5, .3]}], [{"id": "title", "fontsize": 23}],
                  [{"id": "legend", "fontsize": 8}], [{"id": "title", "text": "not allowed"}]):
        with pytest.raises(ValueError):
            layout_review._apply(spec, layout_review._Proposal(edits=edits))


def test_review_rollback_after_render_failure(tmp_path, monkeypatch):
    from gis_agent.integrations.plotting.layout_spec import default_elements, save_layout_spec

    figures = FigureService()
    names = ("map.png", "map.svg", "preview.png", "manifest.json", "layout_spec.json")
    for name in names:
        (tmp_path / name).write_text("draft")
    elements = default_elements()
    elements["map_panels"] = [dict(id="main", bbox=[.1, .2, .9, .85], visible=True)]
    save_layout_spec({"version": 1, "canvas": {}, "elements": elements}, tmp_path / "layout_spec.json")
    drafts = {name: (tmp_path / name).read_bytes() for name in names}

    def fail(**kwargs):
        for name in names:
            (tmp_path / name).write_text("partial")
        raise RuntimeError("test interrupted renderer")

    monkeypatch.setattr(figures, "rerender_layout", fail)
    with pytest.raises(RuntimeError):
        figures._try_reviewed_layout(tmp_path, {}, {})
    assert all((tmp_path / name).read_bytes() == drafts[name] for name in names)
    assert set(x.name for x in tmp_path.iterdir()) == set(names)


def test_review_detects_legend_over_colorbar_but_allows_map_decorations():
    spec = {"elements": {
        "map_panels": [{"bbox": [.1, .2, .9, .85]}], "title": {},
        "north_arrows": [{"visible": True, "bbox": [.8, .7, .85, .8]}],
        "legends": [{"visible": True, "bbox": [.1, .05, .8, .1]}],
        "colorbars": [{"visible": True, "bbox": [.4, .06, .7, .08]}],
    }}
    assert list(layout_review.component_conflicts(spec)) == [("legend", "colorbar")]
