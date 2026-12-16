"""Backend-Tests: python -m pytest -q tests

Die Dashboard-Tests laufen gegen einen nachgebildeten CNC-Dashboard-Server (gleiche REST-API).
Mit CAM_STUDIO_DASHBOARD=http://host:8096 wird stattdessen ein echtes Dashboard verwendet.
"""

import json
import os
import sys
import tempfile
import threading

import pytest

os.environ["CAM_STUDIO_DATA"] = tempfile.mkdtemp(prefix="camstudio-test-")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from flask import Flask, jsonify, request  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

from cam_studio import dashboard, server, store  # noqa: E402


@pytest.fixture()
def client():
    c = server.app.test_client()
    c.environ_base["HTTP_X_STUDIO_TOKEN"] = server.TOKEN
    return c


# ------------------------------------------------------------ nachgebildetes Dashboard
def _fake_dashboard():
    app = Flask("fake")
    db = {"materials": [{"id": "m-mdf", "name": "MDF", "builtin": True}], "tools": [], "jobs": {}, "loaded": None}

    @app.get("/api/system")
    def system():
        return jsonify({"version": "1.0.0", "update": {}, "backups": [], "git": True})

    @app.get("/api/status")
    def status():
        return jsonify({"connected": True, "state": "Idle", "job": None})

    @app.get("/api/settings")
    def settings():
        return jsonify({"max_rpm": 12000, "s_max": 1000, "max_feed_xy": 1200.0, "max_feed_z": 400.0, "safe_z": 6.0,
                        "spindle_delay": 4.0, "work_x": 300.0, "work_y": 180.0, "work_z": 45.0, "port": "/dev/ttyUSB0"})

    def lst(kind):
        return jsonify(db[kind])

    def create(kind):
        it = dict(request.get_json(), id=f"u-{len(db[kind])}", builtin=False)
        db[kind].append(it)
        return jsonify({"ok": True, "item": it})

    def update(kind, pid):
        for i, it in enumerate(db[kind]):
            if it["id"] == pid:
                db[kind][i] = dict(request.get_json(), id=pid, builtin=False)
        return jsonify({"ok": True})

    for kind in ("materials", "tools"):
        app.add_url_rule(f"/api/{kind}", f"l{kind}", lambda k=kind: lst(k), methods=["GET"])
        app.add_url_rule(f"/api/{kind}", f"c{kind}", lambda k=kind: create(k), methods=["POST"])
        app.add_url_rule(f"/api/{kind}/<pid>", f"u{kind}", lambda pid, k=kind: update(k, pid), methods=["PUT"])

    @app.post("/api/jobs")
    def jobs():
        b = request.get_json()
        db["jobs"][b["name"]] = b
        return jsonify({"ok": True, "name": b["name"]})

    @app.post("/api/job/load")
    def load():
        db["loaded"] = request.get_json()["name"]
        return jsonify({"ok": True, "info": {}})

    srv = make_server("127.0.0.1", 0, app)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{srv.server_port}", db, srv


@pytest.fixture(scope="module")
def dash():
    real = os.environ.get("CAM_STUDIO_DASHBOARD")
    if real:
        yield real, None
        return
    url, db, srv = _fake_dashboard()
    yield url, db
    srv.shutdown()


# ------------------------------------------------------------------------ Tests
def test_token_required():
    c = server.app.test_client()
    assert c.get("/api/settings").status_code == 403
    assert c.get("/").status_code == 200


def test_index_and_static(client):
    r = client.get("/")
    assert b"CNC-CAM-STUDIO" in r.data and server.TOKEN.encode() in r.data
    r = client.get("/static/vendor/occt-import-js.wasm")
    assert r.status_code == 200 and r.mimetype == "application/wasm"
    for js in ("main.js", "cam.js", "cam-worker.js", "sim.js", "sim-engine.js", "viewer.js", "profiles.js", "api.js"):
        assert client.get(f"/static/js/{js}").status_code == 200, js


def test_defaults_match_dashboard_format():
    mats, tools = store.materials.defaults(), store.tools.defaults()
    assert len(mats) >= 20 and len(tools) >= 10
    for m in mats:
        assert set(store.MATERIAL_FIELDS) <= set(m)
    for t in tools:
        assert set(store.TOOL_FIELDS) <= set(t)


def test_settings_roundtrip(client):
    r = client.post("/api/settings", json={"safe_z": 7.5, "out_ext": "gcode", "unbekannt": 1})
    assert r.json["settings"]["safe_z"] == 7.5 and r.json["settings"]["out_ext"] == ".gcode"
    assert "unbekannt" not in client.get("/api/settings").json
    assert client.post("/api/settings", json={"max_rpm": -5}).status_code == 400
    client.post("/api/settings", json={"out_ext": ".nc", "safe_z": 5})


def test_profiles_crud_and_import(client):
    tool = {"name": "Test-Fräser 2 mm", "type": "flat", "diameter": 2, "flutes": 2, "cut_length": 8, "angle": 0, "tip": 0}
    r = client.post("/api/tools", json=tool)
    tid = r.json["item"]["id"]
    assert any(t["id"] == tid for t in client.get("/api/tools").json)
    assert client.put(f"/api/tools/{tid}", json=dict(tool, cut_length=10)).json["item"]["cut_length"] == 10
    builtin = store.tools.defaults()[0]["id"]
    assert client.put(f"/api/tools/{builtin}", json=tool).status_code == 400
    # Import: gleicher Name → aktualisieren, mitgelieferter Name → überspringen
    r = client.post("/api/profiles/import", json={"tools": [dict(tool, cut_length=12), dict(tool, name=store.tools.defaults()[0]["name"])]})
    assert r.json["tools"] == [0, 1, 1]
    assert client.delete(f"/api/tools/{tid}").status_code == 200


def test_save_without_window(client):
    r = client.post("/api/save", json={"name": "teil.nc", "content": "G21\nM2\n"})
    assert r.json["path"].endswith("teil.nc") and open(r.json["path"], encoding="utf-8").read() == "G21\nM2\n"
    r = client.post("/api/save-many", json={"files": [{"name": "a.nc", "content": "M2\n"}, {"name": "../b.nc", "content": "M2\n"}]})
    assert len(r.json["paths"]) == 2 and all(os.path.dirname(p) == r.json["folder"] for p in r.json["paths"])


def test_gcode_info(client):
    r = client.post("/api/gcode/info", json={"gcode": "G21 G90\nG0 Z5\nG1 X10 Y10 Z-1 F500\nM2\n"})
    assert r.json["bbox"][3] == 10 and r.json["seconds"] > 0


def test_dashboard_bridge(client, dash):
    url, db = dash
    r = client.post("/api/dashboard/info", json={"url": url})
    assert r.json["ok"] and r.json["info"]["version"]
    client.post("/api/settings", json={"dashboard_url": url})
    r = client.post("/api/dashboard/machine", json={})
    assert set(r.json["values"]) <= set(dashboard.MACHINE_KEYS)
    if db is not None:
        assert r.json["settings"]["max_rpm"] == 12000 and "port" not in r.json["values"]
    # eigenes Profil zum Dashboard und zurück
    mat = {"name": "Test-Material CAM-Studio", "category": "Eigene", "rpm": 9000, "chipload": 0.02, "doc_factor": 0.4,
           "doc_max": 1, "stepover": 0.4, "finish_stepover": 0.1, "plunge_factor": 0.25, "feed_max": 700,
           "allowance": 0.2, "feed_engrave": 300, "doc_engrave": 0.3, "note": "Test"}
    client.post("/api/materials", json=mat)
    r = client.post("/api/dashboard/push-profiles", json={})
    assert r.json["materials"][0] + r.json["materials"][1] >= 1
    r = client.post("/api/dashboard/push-profiles", json={})
    assert r.json["materials"][0] == 0  # zweites Mal nur aktualisieren
    r = client.post("/api/dashboard/pull-profiles", json={})
    assert r.json["ok"]
    # Job senden + laden
    g = "(CNC-CAM-Studio-MK1 test)\nG21 G90 G94 G17\nG0 Z5\nM5\nM2\n"
    r = client.post("/api/dashboard/send", json={"name": "camstudio_test.nc", "gcode": g, "meta": {"tool": "T"}, "load": True})
    assert r.json["ok"] and r.json["loaded"], r.json
    if db is not None:
        assert db["jobs"]["camstudio_test.nc"]["gcode"] == g and db["loaded"] == "camstudio_test.nc"
    client.post("/api/settings", json={"dashboard_url": ""})


def test_dashboard_unreachable(client):
    r = client.post("/api/dashboard/info", json={"url": "127.0.0.1:1"})
    assert r.status_code == 400 and "nicht erreichbar" in r.json["error"]
    r = client.post("/api/dashboard/send", json={"gcode": "M2", "url": ""})
    assert r.status_code == 400


def test_url_normalize():
    assert dashboard.normalize("cnc.local") == "http://cnc.local:8096"
    assert dashboard.normalize("http://192.168.1.5:8096/") == "http://192.168.1.5:8096"
    with pytest.raises(ValueError):
        dashboard.normalize("")


def test_project_file_is_json(client):
    prj = {"app": "CNC-CAM-Studio-MK1", "format": 1, "model": {"name": "x.stp", "data": ""}}
    r = client.post("/api/save", json={"name": "x.camstudio", "content": json.dumps(prj), "kind": "project"})
    assert json.load(open(r.json["path"], encoding="utf-8"))["app"] == "CNC-CAM-Studio-MK1"


def test_builtin_tools_removable(client):
    builtin = [t for t in client.get("/api/tools").json if t["builtin"]]
    first = builtin[0]["id"]
    # einzelnes mitgeliefertes Werkzeug löschen → ausgeblendet, wiederherstellbar
    assert client.delete(f"/api/tools/{first}").json["removed"] == "mitgeliefert"
    assert first not in [t["id"] for t in client.get("/api/tools").json]
    assert [t["id"] for t in client.get("/api/tools/hidden").json] == [first]
    assert client.put(f"/api/tools/{first}", json=builtin[0]).status_code == 400  # bleibt schreibgeschützt
    # alle löschen → nur eigene Werkzeuge
    own = client.post("/api/tools", json={"name": "Mein Fräser 4 mm", "type": "flat", "diameter": 4, "flutes": 3,
                                           "cut_length": 15, "angle": 0, "tip": 0}).json["item"]
    assert client.post("/api/tools/hide-builtin", json={}).json["count"] == len(builtin) - 1
    assert [t["id"] for t in client.get("/api/tools").json] == [own["id"]]
    # mitgelieferte Materialien bleiben geschützt
    mat = store.materials.defaults()[0]["id"]
    assert client.delete(f"/api/materials/{mat}").status_code == 400
    # Import eines Werkzeugs mit dem Namen eines gelöschten mitgelieferten → wird eigenes
    r = client.post("/api/profiles/import", json={"tools": [dict(builtin[0], builtin=False)]})
    assert r.json["tools"][0] == 1
    # wiederherstellen
    assert client.post("/api/tools/restore", json={}).json["count"] == len(builtin)
    assert len([t for t in client.get("/api/tools").json if t["builtin"]]) == len(builtin)
    for t in client.get("/api/tools").json:
        if not t["builtin"]:
            client.delete(f"/api/tools/{t['id']}")


def test_drill_and_router_tools(client):
    tools = store.tools.defaults()
    types = {t["type"] for t in tools}
    assert {"drill", "router"} <= types
    router = next(t for t in tools if t["type"] == "router" and t["diameter"] == 2)
    assert router["rpm"] > 10000 and router["feed"] > 0  # Herstellerwerte werden auf die Maschine umgerechnet
    for t in tools:
        assert "(" not in t["name"] or t["name"].count("(") == t["name"].count(")")
        if t["type"] == "drill":
            assert 60 <= t["angle"] <= 180
    # eigener Bohrer mit Herstellerwerten, Zusatzfelder bleiben erhalten
    drill = {"name": "Test-Bohrer 0,9", "type": "drill", "diameter": 0.9, "flutes": 2, "cut_length": 7,
             "angle": 130, "tip": 0, "rpm": 60000, "feed": 0, "plunge": 1200}
    r = client.post("/api/tools", json=drill)
    item = r.json["item"]
    assert item["rpm"] == 60000 and item["plunge"] == 1200
    # ältere Profile (ohne Zusatzfelder) und Dashboard-Profile bleiben gültig
    old = {"name": "Alt-Fräser", "type": "flat", "diameter": 3, "flutes": 2, "cut_length": 10, "angle": 0, "tip": 0}
    assert client.post("/api/tools", json=old).status_code == 200
    # unbekannter Typ / negativer Wert werden abgelehnt
    assert client.post("/api/tools", json=dict(old, name="X", type="laser")).status_code == 400
    assert client.post("/api/tools", json=dict(drill, name="Y", rpm=-1)).status_code == 400
    for t in client.get("/api/tools").json:
        if not t["builtin"]:
            client.delete(f"/api/tools/{t['id']}")
