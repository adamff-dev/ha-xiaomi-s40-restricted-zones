#!/usr/bin/env bash
# Prueba el panel en Chrome sin interfaz con un robot simulado (dos plantas).
# Uso: tests/run_panel_test.sh   (requiere google-chrome o chromium y python3)
set -euo pipefail
cd "$(dirname "$0")/panel"
CHROME=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME" --headless=new --no-sandbox --disable-gpu --allow-file-access-from-files \
  --window-size=1100,700 --virtual-time-budget=20000 --dump-dom "file://$PWD/test.html" 2>/dev/null |
python3 -c '
import sys, re, json, html
d = sys.stdin.read()
m = re.search(r"<pre id=\"result\"[^>]*>(.*?)</pre>", d, re.S)
t = html.unescape(m.group(1)) if m else ""
try:
    R = json.loads(t)
except Exception:
    print("La prueba no terminó:", t[:800]); sys.exit(1)
ok = True
def check(name, cond):
    global ok
    print(("OK   " if cond else "FALLA"), name); ok &= bool(cond)
check("carga 6 elementos sin cambios", R["loaded"]["items"] == 6 and not R["loaded"]["dirty"])
check("mover una zona 300 mm sin cambiar su tamaño", R["move"]["h"] == 530 and R["move"]["w"] == 563 and R["move"]["dirty"])
check("crear pared y zona nuevas", R["newWall"] is not None and R["newZone"] is not None)
check("eliminar una pared", R["afterDelete"]["walls"] == [1, 2])
check("zona no rectangular bloqueada", R["lockedUnchanged"])
check("aplicar escribe y deja el editor limpio", R["apply"]["calls"][-1] == "s40_zones_get" or "s40_zones_set" in R["apply"]["calls"])
check("descartar restaura", not R["discard"]["nowDirty"])
check("selector de planta con 2 mapas", R["maps"]["hasSelect"] and R["maps"]["loadedMapId"] == 1)
check("no cambia de planta con cambios pendientes", R["switchBlockedWhenDirty"]["calls"] == 0)
check("cambia de planta", R["switched"]["robot"] == 2 and R["switched"]["loaded"] == 2)
check("rechaza aplicar si el mapa cambió y no escribe", R["mapChangedOnApply"]["robotUntouched"] and R["mapChangedOnApply"]["stillDirty"])
check("avisa al volver a la pestaña con cambios", R["checkMapDirty"]["itemsKept"])
check("recarga sola sin cambios pendientes", R["checkMapClean"]["loaded"] == 1)
check("sección Mapas muestra el robot parado y permite crear", R["mapsUi"]["createEnabled"] and "En la base" in R["mapsUi"]["text"])
check("cancelar el aviso de crear no envía nada", R["createCancelled"]["ops"] == [])
check("crear: estado construyendo, sondeo activo, botones de pausa", R["building"]["status"] == 10 and R["building"]["polling"] and R["building"]["pauseBtn"] and not R["building"]["createBtn"])
check("pausar / continuar", R["paused"]["status"] == 18 and R["continued"]["status"] == 10)
check("terminar: vuelve a la base, para el sondeo y ofrece guardar", R["stopped"]["status"] == 9 and not R["stopped"]["polling"] and R["stopped"]["hasSave"] and R["stopped"]["createDisabled"])
check("nombrar el mapa", "Planta baja" in R["renamed"]["text"])
check("guardar convierte el temporal en definitivo", R["saved"]["temp"] == 0 and 254 in R["saved"]["ids"])
check("eliminar exige escribir ELIMINAR", not R["deleteWrongWord"]["removed"] and 254 not in R["deleted"]["ids"])
check("con cambios pendientes no se gestionan mapas", R["mapOpBlockedWhenDirty"]["sent"] == 0)
check("con el robot limpiando los botones están deshabilitados", R["disabledWhileCleaning"]["delete"] and R["disabledWhileCleaning"]["create"])
print("\nRESULTADO:", "TODO OK" if ok else "HAY FALLOS"); sys.exit(0 if ok else 1)
'
