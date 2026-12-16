"""Einstellungen sowie Material- und Werkzeugprofile.

Mitgelieferte Profile liegen in cam_studio/defaults/ (identisch mit dem CNC-Dashboard-MK1),
eigene Profile und Einstellungen im Datenordner (siehe paths.data_dir()).
Das Format der Profile ist dasselbe wie im CNC-Dashboard, damit sie ausgetauscht werden können.
"""

import json
import os
import threading
import time
import uuid

from .paths import PKG, data_dir

DATA = data_dir()

DEFAULT_SETTINGS = {
    # Maschine (Genmitsu 3018-PROVer) – gleiche Bedeutung wie im CNC-Dashboard
    "work_x": 300.0, "work_y": 180.0, "work_z": 45.0,
    "max_rpm": 10000,           # 775er-Spindel bei S-Maximum
    "s_max": 1000,              # GRBL $30
    "max_feed_xy": 1000.0,      # GRBL $110/$111
    "max_feed_z": 500.0,        # GRBL $112
    "safe_z": 5.0,
    "spindle_delay": 3.0,
    # Ausgabe
    "out_dir": "",              # Standardordner für G-Code (leer = Dokumente)
    "out_ext": ".nc",
    # Simulation
    "sim_res": 0.0,             # 0 = automatisch
    "sim_tol": 0.05,            # Toleranz für den Vergleich mit dem Bauteil (mm)
    "sim_speed": 20.0,
    # CNC-Dashboard (Raspberry Pi)
    "dashboard_url": "",        # z. B. http://cnc.local:8096
}

_lock = threading.RLock()


def _ensure():
    os.makedirs(DATA, exist_ok=True)


def _read(path, fallback):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return fallback


def _write(path, obj):
    _ensure()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


# ------------------------------------------------------------------ Einstellungen
def get_settings():
    with _lock:
        s = dict(DEFAULT_SETTINGS)
        s.update({k: v for k, v in _read(os.path.join(DATA, "settings.json"), {}).items() if k in DEFAULT_SETTINGS})
        return s


def save_settings(new):
    with _lock:
        cur = get_settings()
        for k, v in (new or {}).items():
            if k not in DEFAULT_SETTINGS:
                continue
            d = DEFAULT_SETTINGS[k]
            try:
                if isinstance(d, bool):
                    v = bool(v)
                elif isinstance(d, int):
                    v = int(float(v))
                elif isinstance(d, float):
                    v = float(v)
                else:
                    v = str(v).strip()
            except (TypeError, ValueError):
                raise ValueError(f"Ungültiger Wert für {k}")
            if isinstance(d, (int, float)) and not isinstance(d, bool) and v < 0:
                raise ValueError(f"Wert für {k} darf nicht negativ sein")
            cur[k] = v
        if cur["out_ext"] and not cur["out_ext"].startswith("."):
            cur["out_ext"] = "." + cur["out_ext"]
        _write(os.path.join(DATA, "settings.json"), cur)
        return cur


# ------------------------------------------------------------------------ Profile
class ProfileStore:
    """Mitgelieferte (schreibgeschützte) plus eigene Profile."""

    def __init__(self, kind, required, removable_builtin=False, optional=None):
        self.kind = kind
        self.required = required
        self.optional = optional or {}  # Zusatzfelder (fehlen in Profilen älterer Versionen/des Dashboards)
        self.removable_builtin = removable_builtin  # mitgelieferte Profile dürfen „gelöscht“ (ausgeblendet) werden
        self.default_path = os.path.join(PKG, "defaults", f"{kind}.json")
        self.user_path = os.path.join(DATA, f"{kind}.json")
        self.hidden_path = os.path.join(DATA, f"{kind}_ausgeblendet.json")

    def hidden_ids(self):
        if not self.removable_builtin:
            return set()
        return set(_read(self.hidden_path, []))

    def defaults(self, include_hidden=False):
        items = _read(self.default_path, [])
        hidden = set() if include_hidden else self.hidden_ids()
        out = []
        for it in items:
            it["builtin"] = True
            if it["id"] not in hidden:
                out.append(it)
        return out

    def hidden(self):
        """Gelöschte (ausgeblendete) mitgelieferte Profile."""
        ids = self.hidden_ids()
        return [it for it in self.defaults(include_hidden=True) if it["id"] in ids]

    def hide_builtin(self, ids=None):
        """Mitgelieferte Profile ausblenden – ids=None: alle. Gibt die Anzahl neu ausgeblendeter zurück."""
        if not self.removable_builtin:
            raise ValueError("Mitgelieferte Profile können hier nicht gelöscht werden")
        with _lock:
            all_ids = [d["id"] for d in self.defaults(include_hidden=True)]
            cur = self.hidden_ids()
            new = set(all_ids if ids is None else [i for i in ids if i in all_ids])
            _write(self.hidden_path, sorted(cur | new))
            return len(new - cur)

    def restore(self, ids=None):
        """Ausgeblendete mitgelieferte Profile zurückholen – ids=None: alle."""
        with _lock:
            cur = self.hidden_ids()
            keep = set() if ids is None else cur - set(ids)
            _write(self.hidden_path, sorted(keep))
            return len(cur - keep)

    def user(self):
        items = _read(self.user_path, [])
        for it in items:
            it["builtin"] = False
        return items

    def all(self):
        return self.defaults() + self.user()

    def get(self, pid):
        for it in self.all():
            if it["id"] == pid:
                return it
        return None

    def _validate(self, item):
        out = {}
        for key, typ in self.required.items():
            if key not in item:
                raise ValueError(f"Feld fehlt: {key}")
            try:
                out[key] = typ(item[key])
            except (TypeError, ValueError):
                raise ValueError(f"Ungültiger Wert für {key}")
        for key in ("note", "category", "type"):
            if key in item and key not in out:
                out[key] = str(item[key])[:500]
        for key, typ in self.optional.items():
            if item.get(key) in (None, ""):
                continue
            try:
                out[key] = typ(item[key])
            except (TypeError, ValueError):
                raise ValueError(f"Ungültiger Wert für {key}")
            if out[key] < 0:
                raise ValueError(f"Wert für {key} darf nicht negativ sein")
        if not str(out.get("name", "")).strip():
            raise ValueError("Name fehlt")
        if self.kind == "tools":
            if out.get("type") not in TOOL_TYPES:
                raise ValueError("Unbekannter Werkzeugtyp: " + str(out.get("type")))
            if out["diameter"] <= 0:
                raise ValueError("Durchmesser muss größer 0 sein")
        return out

    def save(self, item, pid=None):
        with _lock:
            data = self._validate(item)
            data["updated"] = int(time.time())
            users = _read(self.user_path, [])
            if pid:
                if any(d["id"] == pid for d in self.defaults(include_hidden=True)):
                    raise ValueError("Mitgelieferte Profile sind schreibgeschützt – bitte kopieren")
                for i, u in enumerate(users):
                    if u["id"] == pid:
                        data["id"] = pid
                        users[i] = data
                        break
                else:
                    raise KeyError(pid)
            else:
                data["id"] = "u-" + uuid.uuid4().hex[:10]
                users.append(data)
            _write(self.user_path, users)
            data["builtin"] = False
            return data

    def delete(self, pid):
        with _lock:
            users = _read(self.user_path, [])
            new = [u for u in users if u["id"] != pid]
            if len(new) != len(users):
                _write(self.user_path, new)
                return "eigenes"
            if any(d["id"] == pid for d in self.defaults()):
                if not self.removable_builtin:
                    raise ValueError("Mitgelieferte Profile sind schreibgeschützt")
                self.hide_builtin([pid])
                return "mitgeliefert"
            raise KeyError(pid)

    def merge(self, items):
        """Fremde eigene Profile übernehmen (Import/Dashboard). Gleicher Name → überschreiben.

        Gibt (neu, aktualisiert, übersprungen) zurück.
        """
        added = updated = skipped = 0
        with _lock:
            users = _read(self.user_path, [])
            builtin_names = {d["name"].strip().lower() for d in self.defaults()}
            for it in items or []:
                if it.get("builtin"):
                    skipped += 1
                    continue
                try:
                    data = self._validate(it)
                except ValueError:
                    skipped += 1
                    continue
                key = data["name"].strip().lower()
                if key in builtin_names:
                    skipped += 1
                    continue
                data["updated"] = int(it.get("updated") or time.time())
                for i, u in enumerate(users):
                    if u["name"].strip().lower() == key:
                        data["id"] = u["id"]
                        users[i] = data
                        updated += 1
                        break
                else:
                    data["id"] = "u-" + uuid.uuid4().hex[:10]
                    users.append(data)
                    added += 1
            _write(self.user_path, users)
        return added, updated, skipped


MATERIAL_FIELDS = {
    "name": str, "category": str, "rpm": float, "chipload": float, "doc_factor": float, "doc_max": float,
    "stepover": float, "finish_stepover": float, "plunge_factor": float, "feed_max": float,
    "allowance": float, "feed_engrave": float, "doc_engrave": float,
}
TOOL_FIELDS = {
    "name": str, "type": str, "diameter": float, "flutes": int, "cut_length": float,
    "angle": float, "tip": float,
}
# Werkzeugtypen: flat, ball, vbit, router (Kontur-/Raspelfräser), drill (Bohrer)
TOOL_TYPES = ("flat", "ball", "vbit", "router", "drill")
# Herstellerwerte (0 = aus dem Materialprofil berechnen)
TOOL_OPTIONAL = {"rpm": float, "feed": float, "plunge": float}

materials = ProfileStore("materials", MATERIAL_FIELDS)
tools = ProfileStore("tools", TOOL_FIELDS, removable_builtin=True, optional=TOOL_OPTIONAL)
