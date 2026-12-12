# Änderungen

## v1.0.0 – 2026-12-12
- Erste Version: eigenständiges Programm (Windows-exe, Mac-App) für Fräsvorbereitung und Simulation zum CNC-Dashboard-MK1
- CAM mit dem Rechenkern des Dashboards: STEP/IGES/STL, Ausrichtung, Rohteil, Planfräsen, Schruppen, Schlichten, Kontur mit Haltestegen
- G-Code speichern (Dialog, mehrere Dateien in einen Ordner) und direkt an das CNC-Dashboard senden (optional gleich laden)
- Projekte (.camstudio) mit Modell und allen Einstellungen
- Simulation: Materialabtrag als Höhenkarte für Schaft-, Kugel- und V-Fräser, Abspielen 1×–2000×, Zeilensprung, mehrere Dateien nacheinander
- Prüfung: Eilgang im Material, Spindel aus, Schaft im Material, Fahrt unter das Rohteil, Arbeitsbereich, GRBL-1.1-Befehle
- Soll-Ist-Vergleich mit dem Bauteil (Toleranzband, Restmaterial, Verletzung)
- Profile wie im Dashboard, Import/Export, Abgleich mit dem Dashboard, Maschinenwerte vom Dashboard übernehmen
- GitHub Actions: Tests, Windows-exe, Mac-App, Offline-Build-Kit, Release bei Tag
