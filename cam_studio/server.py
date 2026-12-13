"""Lokaler Programmkern: liefert die Oberfläche an das Programmfenster und stellt
Profile, Einstellungen, Dateidialoge und die Verbindung zum CNC-Dashboard bereit.

Der Server lauscht nur auf 127.0.0.1 an einem zufälligen Port und verlangt ein
Sitzungs-Token – er ist also weder im Netzwerk noch für andere Webseiten erreichbar.
"""

import json
import mimetypes
import os
import secrets
import subprocess
import sys
import time

from flask import Flask, abort, jsonify, render_template, request, send_file

from . import dashboard, gcode_info, store
from .paths import APP_NAME, PKG, version
from .store import DATA

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")

TOKEN = secrets.token_hex(16)

app = Flask(__name__, static_folder=os.path.join(PKG, "static"), template_folder=os.path.join(PKG, "templates"))
app.config["MAX_CONTENT_LENGTH"] = 400 * 1024 * 1024
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.json.sort_keys = False


class Dialogs:
    """Dateidialoge. Im Programmfenster setzt main.py hier pywebview ein.
    Ohne Fenster (Entwicklung im Browser, Tests) wird in den Datenordner „ausgabe“ geschrieben."""

    window = None

    def save_file(self, name, directory, types):
        if not self.window:
            d = os.path.join(DATA, "ausgabe")
            os.makedirs(d, exist_ok=True)
            return os.path.join(d, name)
        import webview
        kind = getattr(getattr(webview, "FileDialog", None), "SAVE", None) or webview.SAVE_DIALOG
        r = self.window.create_file_dialog(kind, directory=directory or "", save_filename=name, file_types=types)
        if isinstance(r, (list, tuple)):
            r = r[0] if r else None
        return r or None

    def folder(self, directory):
        if not self.window:
            d = os.path.join(DATA, "ausgabe")
            os.makedirs(d, exist_ok=True)
            return d
        import webview
        kind = getattr(getattr(webview, "FileDialog", None), "FOLDER", None) or webview.FOLDER_DIALOG
        r = self.window.create_file_dialog(kind, directory=directory or "")
        if isinstance(r, (list, tuple)):
            r = r[0] if r else None
        return r or None


dialogs = Dialogs()


def ok(**kw):
    return jsonify({"ok": True, **kw})


@app.errorhandler(RuntimeError)
@app.errorhandler(ValueError)
def _err(e):
    return jsonify({"ok": False, "error": str(e)}), 400


@app.errorhandler(KeyError)
def _nf(e):
    return jsonify({"ok": False, "error": f"Nicht gefunden: {e}"}), 404


@app.errorhandler(413)
def _big(e):
    return jsonify({"ok": False, "error": "Datei zu groß"}), 413


@app.before_request
def _guard():
    if request.path.startswith("/api/") and request.headers.get("X-Studio-Token") != TOKEN:
        abort(403)


def body():
    return request.get_json(silent=True) or {}


def default_dir():
    d = store.get_settings().get("out_dir") or ""
    if d and os.path.isdir(d):
        return d
    for cand in (os.path.join(os.path.expanduser("~"), "Documents"), os.path.join(os.path.expanduser("~"), "Dokumente"),
                 os.path.expanduser("~")):
        if os.path.isdir(cand):
            return cand
    return ""


def _remember_dir(path):
    try:
        store.save_settings({"out_dir": os.path.dirname(path)})
    except (OSError, ValueError):
        pass


def _write_text(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


# --------------------------------------------------------------------- Seiten
@app.route("/")
def index():
    return render_template("index.html", version=version(), token=TOKEN)


@app.route("/favicon.ico")
def favicon():
    return send_file(os.path.join(app.static_folder, "favicon.svg"), mimetype="image/svg+xml")


# ------------------------------------------------------------------ Profile
def _profile_routes(kind, st):
    def list_():
        return jsonify(st.all())

    def create():
        return ok(item=st.save(body()))

    def update(pid):
        return ok(item=st.save(body(), pid))

    def delete(pid):
        return ok(removed=st.delete(pid))

    def hidden():
        return jsonify(st.hidden())

    def hide_all():
        b = body()
        return ok(count=st.hide_builtin(b.get("ids")))

    def restore():
        b = body()
        return ok(count=st.restore(b.get("ids")))

    # feste Pfade vor /<pid> registrieren
    app.add_url_rule(f"/api/{kind}/hidden", f"{kind}_hidden", hidden, methods=["GET"])
    app.add_url_rule(f"/api/{kind}/hide-builtin", f"{kind}_hide", hide_all, methods=["POST"])
    app.add_url_rule(f"/api/{kind}/restore", f"{kind}_restore", restore, methods=["POST"])
    app.add_url_rule(f"/api/{kind}", f"{kind}_list", list_, methods=["GET"])
    app.add_url_rule(f"/api/{kind}", f"{kind}_create", create, methods=["POST"])
    app.add_url_rule(f"/api/{kind}/<pid>", f"{kind}_update", update, methods=["PUT"])
    app.add_url_rule(f"/api/{kind}/<pid>", f"{kind}_delete", delete, methods=["DELETE"])


_profile_routes("materials", store.materials)
_profile_routes("tools", store.tools)


@app.post("/api/profiles/export")
def api_profiles_export():
    data = {"app": APP_NAME, "version": version(), "exported": time.strftime("%Y-%m-%d %H:%M"),
            "materials": store.materials.user(), "tools": store.tools.user()}
    path = dialogs.save_file("eigene-profile.json", default_dir(), ("Profile (*.json)", "Alle Dateien (*.*)"))
    if not path:
        return ok(path=None)
    _write_text(path, json.dumps(data, ensure_ascii=False, indent=2))
    return ok(path=path, count=len(data["materials"]) + len(data["tools"]))


@app.post("/api/profiles/import")
def api_profiles_import():
    b = body()
    m = store.materials.merge(b.get("materials"))
    t = store.tools.merge(b.get("tools"))
    return ok(materials=m, tools=t)


# ---------------------------------------------------------------- Einstellungen
@app.get("/api/settings")
def api_settings():
    return jsonify(store.get_settings())


@app.post("/api/settings")
def api_settings_save():
    return ok(settings=store.save_settings(body()))


@app.get("/api/system")
def api_system():
    return jsonify({"version": version(), "data_dir": DATA, "platform": sys.platform,
                    "window": dialogs.window is not None})


@app.post("/api/open-folder")
def api_open_folder():
    path = body().get("path") or DATA
    if not os.path.isdir(path):
        path = os.path.dirname(path)
    if not os.path.isdir(path):
        raise ValueError("Ordner existiert nicht")
    if sys.platform == "win32":
        os.startfile(path)  # noqa: S606 – Ordner im Explorer öffnen
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])
    return ok()


# ------------------------------------------------------------------ Dateien
@app.post("/api/save")
def api_save():
    """Eine Datei speichern (G-Code oder Projekt) – mit „Speichern unter“-Dialog."""
    b = body()
    content = b.get("content")
    if not isinstance(content, str) or not content:
        raise ValueError("Kein Inhalt zum Speichern")
    kind = b.get("kind", "gcode")
    if kind == "project":
        types = ("CAM-Studio-Projekt (*.camstudio)", "Alle Dateien (*.*)")
    else:
        types = ("G-Code (*.nc;*.gcode;*.ngc;*.tap)", "Alle Dateien (*.*)")
    path = dialogs.save_file(os.path.basename(b.get("name") or "programm.nc"), default_dir(), types)
    if not path:
        return ok(path=None)
    _write_text(path, content)
    _remember_dir(path)
    return ok(path=path)


@app.post("/api/save-many")
def api_save_many():
    """Mehrere G-Code-Dateien in einen gewählten Ordner schreiben."""
    files = body().get("files") or []
    if not files:
        raise ValueError("Keine Dateien")
    folder = dialogs.folder(default_dir())
    if not folder:
        return ok(paths=None)
    out = []
    for f in files:
        name = os.path.basename(str(f.get("name") or "programm.nc"))
        p = os.path.join(folder, name)
        _write_text(p, str(f.get("content") or ""))
        out.append(p)
    try:
        store.save_settings({"out_dir": folder})
    except (OSError, ValueError):
        pass
    return ok(paths=out, folder=folder)


@app.post("/api/gcode/info")
def api_gcode_info():
    b = body()
    s = store.get_settings()
    return jsonify(gcode_info.analyze(str(b.get("gcode") or ""), rapid=s["max_feed_xy"]))


# --------------------------------------------------------------- CNC-Dashboard
def _url(b=None):
    return (b or {}).get("url") or store.get_settings()["dashboard_url"]


@app.post("/api/dashboard/info")
def api_dash_info():
    return ok(info=dashboard.info(_url(body())))


@app.post("/api/dashboard/machine")
def api_dash_machine():
    vals = dashboard.machine_settings(_url(body()))
    return ok(values=vals, settings=store.save_settings(vals))


@app.post("/api/dashboard/pull-profiles")
def api_dash_pull():
    url = _url(body())
    m = store.materials.merge([x for x in dashboard.profiles(url, "materials") if not x.get("builtin")])
    t = store.tools.merge([x for x in dashboard.profiles(url, "tools") if not x.get("builtin")])
    return ok(materials=m, tools=t)


@app.post("/api/dashboard/push-profiles")
def api_dash_push():
    url = _url(body())
    m = dashboard.push_profiles(url, "materials", store.materials.user())
    t = dashboard.push_profiles(url, "tools", store.tools.user())
    return ok(materials=m, tools=t)


@app.post("/api/dashboard/send")
def api_dash_send():
    b = body()
    if not b.get("gcode"):
        raise ValueError("Kein G-Code")
    return ok(**dashboard.send_job(_url(b), b.get("name") or "programm.nc", b["gcode"], b.get("meta"), bool(b.get("load"))))
