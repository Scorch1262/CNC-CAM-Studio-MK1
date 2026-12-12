"""Start von CNC-CAM-Studio-MK1 als eigenständiges Programmfenster.

Der Programmkern läuft lokal (127.0.0.1, zufälliger Port) und wird in einem eigenen
Fenster angezeigt (Windows: Edge WebView2, macOS: WebKit) – kein Browser nötig.

Aufruf:  python run.py              Programmfenster
         python run.py --browser    nur zur Entwicklung: im Standard-Browser öffnen
"""

import logging
import os
import sys
import threading
import traceback

from werkzeug.serving import make_server

from .paths import APP_NAME, FROZEN, version
from .store import DATA


def _setup_log():
    path = os.path.join(DATA, "cam-studio.log")
    try:
        if os.path.exists(path) and os.path.getsize(path) > 2_000_000:
            os.replace(path, path + ".alt")
    except OSError:
        pass
    handlers = [logging.FileHandler(path, encoding="utf-8")]
    if not FROZEN:
        handlers.append(logging.StreamHandler())
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", handlers=handlers)
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    sys.excepthook = lambda t, v, tb: logging.error("Unerwarteter Fehler:\n%s", "".join(traceback.format_exception(t, v, tb)))
    return path


def _start_server():
    from .server import app
    port = int(os.environ.get("CAM_STUDIO_PORT", "0") or 0)  # nur für Entwicklung/Tests
    srv = make_server("127.0.0.1", port, app, threaded=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    log = _setup_log()
    logging.info("%s v%s startet, Datenordner: %s", APP_NAME, version(), DATA)
    srv = _start_server()
    url = f"http://127.0.0.1:{srv.server_port}/"

    if "--browser" in argv:
        import time
        import webbrowser
        print(f"{APP_NAME} läuft unter {url}  (Beenden mit Strg+C)")
        webbrowser.open(url)
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            return 0

    try:
        import webview
    except ImportError:
        print("pywebview fehlt – bitte 'pip install -r requirements.txt' ausführen.")
        return 1

    from .server import dialogs
    window = webview.create_window(
        f"CNC-CAM-Studio MK1  v{version()}", url, width=1500, height=940, min_size=(1100, 700),
        background_color="#0a0f13", text_select=True)
    dialogs.window = window

    def _maximize():
        try:
            window.maximize()
        except Exception:  # noqa: BLE001 – nicht jede Plattform kann das
            pass

    window.events.shown += _maximize
    kw = {"private_mode": False, "storage_path": os.path.join(DATA, "webview")}
    if sys.platform == "win32":
        kw["gui"] = "edgechromium"
    try:
        webview.start(**kw)
    except TypeError:  # ältere pywebview-Versionen
        webview.start()
    except Exception as e:  # noqa: BLE001
        logging.error("Fenster konnte nicht geöffnet werden: %s", e)
        if sys.platform == "win32":
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(
                    0, "Das Programmfenster konnte nicht geöffnet werden.\n\n"
                       "Bitte die „Microsoft Edge WebView2 Runtime“ installieren:\n"
                       "https://go.microsoft.com/fwlink/p/?LinkId=2124703\n\n"
                       f"Details: {e}\nProtokoll: {log}", APP_NAME, 0x10)
            except Exception:  # noqa: BLE001
                pass
        return 1
    srv.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
