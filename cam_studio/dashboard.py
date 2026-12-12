"""Verbindung zum CNC-Dashboard-MK1 auf dem Raspberry Pi (REST-API, Port 8096).

Genutzt werden nur vorhandene Schnittstellen des Dashboards:
  GET  /api/system              Version (Verbindungstest)
  GET  /api/settings            Maschinenwerte
  GET  /api/materials|tools     Profile
  POST /api/materials|tools     eigenes Profil anlegen
  PUT  /api/materials|tools/ID  eigenes Profil ändern
  POST /api/jobs                G-Code speichern  {name, gcode, meta}
  POST /api/job/load            Job laden          {name}
"""

import json
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT = 8

MACHINE_KEYS = ("work_x", "work_y", "work_z", "max_rpm", "s_max", "max_feed_xy", "max_feed_z", "safe_z", "spindle_delay")


def normalize(url):
    url = (url or "").strip().rstrip("/")
    if not url:
        raise ValueError("Bitte unter Einstellungen die Adresse des CNC-Dashboards eintragen (z. B. http://cnc.local:8096)")
    if "://" not in url:
        url = "http://" + url
    p = urllib.parse.urlparse(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("Ungültige Dashboard-Adresse")
    if p.port is None and p.scheme == "http":
        url = f"{p.scheme}://{p.hostname}:8096{p.path}"
    return url


def _req(base, path, method="GET", body=None, timeout=TIMEOUT):
    url = normalize(base) + path
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error")
        except Exception:  # noqa: BLE001 – Fehlertext ist optional
            msg = None
        raise RuntimeError(f"Dashboard meldet Fehler {e.code}: {msg or e.reason}")
    except (urllib.error.URLError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise RuntimeError(f"CNC-Dashboard nicht erreichbar ({url}): {reason}")
    try:
        out = json.loads(raw.decode("utf-8"))
    except ValueError:
        raise RuntimeError("Antwort ist kein CNC-Dashboard (kein JSON)")
    if isinstance(out, dict) and out.get("ok") is False:
        raise RuntimeError(out.get("error") or "Fehler im Dashboard")
    return out


def info(base):
    s = _req(base, "/api/system", timeout=4)
    if not isinstance(s, dict) or "version" not in s:
        raise RuntimeError("Antwort ist kein CNC-Dashboard-MK1")
    try:
        st = _req(base, "/api/status", timeout=4)
        machine = {"connected": bool(st.get("connected")), "state": st.get("state"),
                   "job": (st.get("job") or {}).get("state") if isinstance(st.get("job"), dict) else None}
    except RuntimeError:
        machine = None
    return {"version": s["version"], "url": normalize(base), "machine": machine}


def machine_settings(base):
    s = _req(base, "/api/settings")
    return {k: s[k] for k in MACHINE_KEYS if k in s}


def profiles(base, kind):
    items = _req(base, f"/api/{kind}")
    if not isinstance(items, list):
        raise RuntimeError("Unerwartete Antwort beim Laden der Profile")
    return items


def push_profiles(base, kind, items):
    """Eigene Profile ins Dashboard schreiben (gleicher Name → überschreiben)."""
    remote = profiles(base, kind)
    by_name = {r["name"].strip().lower(): r for r in remote}
    added = updated = skipped = 0
    for it in items:
        body = {k: v for k, v in it.items() if k not in ("id", "builtin", "updated")}
        r = by_name.get(it["name"].strip().lower())
        if r and r.get("builtin"):
            skipped += 1
        elif r:
            _req(base, f"/api/{kind}/{urllib.parse.quote(r['id'])}", "PUT", body)
            updated += 1
        else:
            _req(base, f"/api/{kind}", "POST", body)
            added += 1
    return added, updated, skipped


def send_job(base, name, gcode, meta=None, load=False):
    r = _req(base, "/api/jobs", "POST", {"name": name, "gcode": gcode, "meta": meta or {}}, timeout=60)
    saved = r.get("name", name)
    loaded = False
    if load:
        _req(base, "/api/job/load", "POST", {"name": saved}, timeout=30)
        loaded = True
    return {"name": saved, "loaded": loaded}
