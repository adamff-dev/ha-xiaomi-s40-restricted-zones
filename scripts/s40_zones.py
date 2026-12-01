#!/usr/bin/env python3
"""Lee y escribe las zonas prohibidas y paredes virtuales del Xiaomi S40 por la LAN.

Uso (dentro del contenedor de Home Assistant):
    python3 /config/scripts/s40_zones.py get
    python3 /config/scripts/s40_zones.py set <JSON en base64>      # {"map_id": N, "areas": [...], "walls": [...]}
    python3 /config/scripts/s40_zones.py switch <map_id>           # cambia la planta (mapa) activa

Siempre imprime una única línea JSON por stdout: {"ok": true, ...} o {"ok": false, "error": ...}.
No usa la nube: el token se lee de la caché local de xiaomi_miot.

Las zonas y paredes (siid 2, piid 13/14) no llevan ID de mapa: el robot las aplica al mapa activo.
Por eso `set` exige el map_id con el que se cargó el editor y se niega a escribir si el activo es otro.
"""
import base64
import glob
import json
import logging
import os
import re
import sys
import time

logging.disable(logging.CRITICAL)
from miio import Device  # noqa: E402

DEVICES_GLOB = os.environ.get("S40_DEVICES_GLOB", "/config/.storage/xiaomi_miot/devices-*.json")
BACKUP_DIR = os.environ.get("S40_BACKUP_DIR", "/config/s40_backups")
KEEP_BACKUPS = 30
SIID = 2
PIID_STATUS = 2
PIID_AREAS = 13
PIID_WALLS = 14
SIID_MAP = 10
PIID_MAP_MGMT = 5
PIID_MAP_ID = 6
AID_SET_MAP = 3
SWITCH_OK_STATUS = {1: "Idle", 2: "Charging", 9: "Charged"}
LIMIT_MM = 200000  # ±200 m: solo para descartar basura evidente
MAX_ITEMS = 32
SWITCH_WAIT_S = 20


def out(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.exit(0 if obj.get("ok") else 1)


class Refuse(Exception):
    """Rechazo controlado: se devuelve al panel con un código para que lo trate."""

    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def find_robot():
    for f in glob.glob(DEVICES_GLOB):
        try:
            devices = json.load(open(f))["data"]["devices"]
        except Exception:
            continue
        for x in devices:
            if "ov81gl" in x.get("model", "") or "S40" in x.get("name", ""):
                if x.get("localip") and x.get("token"):
                    return x["localip"], x["token"], str(x.get("did", ""))
    raise RuntimeError("No encuentro el S40 en la caché de xiaomi_miot")


def connect():
    ip, token, did = find_robot()
    dev = Device(ip, token, timeout=6)
    dev._s40_did = did
    return dev


def call(dev, method, params, tries=3):
    last = None
    for _ in range(tries):
        try:
            return dev.send(method, params)
        except Exception as ex:  # noqa: BLE001
            last = ex
            time.sleep(1)
    raise RuntimeError(f"El robot no responde ({last})")


def read_raw(dev):
    r = call(dev, "get_properties", [{"siid": SIID, "piid": PIID_AREAS}, {"siid": SIID, "piid": PIID_WALLS}])
    for x in r:
        if x.get("code") != 0:
            raise RuntimeError(f"Lectura rechazada (piid {x.get('piid')}, code {x.get('code')})")
    return r[0]["value"], r[1]["value"]


def read_status(dev):
    r = call(dev, "get_properties", [{"siid": SIID, "piid": PIID_STATUS}])
    return r[0].get("value") if r and r[0].get("code") == 0 else None


def read_maps(dev):
    """Devuelve {"current": id|None, "maps": [{id, name, temp, current}]}. Ignora mapas temporales."""
    r = call(dev, "get_properties", [{"siid": SIID_MAP, "piid": PIID_MAP_MGMT}])
    if not r or r[0].get("code") != 0:
        return {"current": None, "maps": []}
    try:
        arr = json.loads(r[0].get("value") or "{}").get("map_array", [])
    except ValueError:
        arr = []
    maps = [
        {"id": m.get("map_id"), "name": m.get("map_name") or "", "temp": bool(m.get("temp")), "current": bool(m.get("is_current"))}
        for m in arr
        if m.get("map_id") is not None
    ]
    cur = next((m["id"] for m in maps if m["current"]), None)
    return {"current": cur, "maps": [m for m in maps if not m["temp"]]}


def parse(raw_areas, raw_walls):
    areas = json.loads(raw_areas or "{}").get("forbidden_regions", [])
    walls = json.loads(raw_walls or "{}").get("restricted_walls", [])
    return (
        [{"id": a["id"], "attr": a.get("fb_attr", 0), "pts": a["fb_point"]} for a in areas],
        [{"id": w["id"], "pts": w["wall_points"]} for w in walls],
    )


def ints(pts, n):
    if not isinstance(pts, list) or len(pts) != n:
        raise ValueError(f"se esperaban {n} coordenadas")
    res = []
    for v in pts:
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ValueError("coordenada no numérica")
        v = int(round(v))
        if abs(v) > LIMIT_MM:
            raise ValueError("coordenada fuera de rango")
        res.append(v)
    return res


def serialize(areas, walls):
    if len(areas) > MAX_ITEMS or len(walls) > MAX_ITEMS:
        raise ValueError("demasiados elementos")
    fb, rw = [], []
    for i, a in enumerate(areas):
        fb.append({"id": int(a.get("id", i)), "fb_attr": int(a.get("attr", 0)), "fb_point": ints(a.get("pts"), 8)})
    for i, w in enumerate(walls):
        rw.append({"id": int(w.get("id", i)), "wall_points": ints(w.get("pts"), 4)})
    for name, lst in (("zonas", fb), ("paredes", rw)):
        ids = [x["id"] for x in lst]
        if len(ids) != len(set(ids)):
            raise ValueError(f"ids repetidos en {name}")
    return (
        json.dumps({"forbidden_regions": fb}, separators=(",", ":")),
        json.dumps({"restricted_walls": rw}, separators=(",", ":")),
    )


def backup(raw_areas, raw_walls, map_id):
    os.makedirs(BACKUP_DIR, exist_ok=True)
    name = time.strftime("s40_zones_%Y%m%d_%H%M%S.json")
    json.dump(
        {
            "ts": time.strftime("%F %T"),
            "map_id": map_id,
            "restricted_sweep_areas": raw_areas,
            "restricted_walls": raw_walls,
        },
        open(os.path.join(BACKUP_DIR, name), "w"),
        indent=1,
    )
    old = sorted(glob.glob(os.path.join(BACKUP_DIR, "s40_zones_*.json")))[:-KEEP_BACKUPS]
    for f in old:
        os.remove(f)
    return name


def snapshot(dev):
    ra, rw = read_raw(dev)
    areas, walls = parse(ra, rw)
    m = read_maps(dev)
    return {"areas": areas, "walls": walls, "map": m, "ts": time.strftime("%F %T")}


def do_get():
    out({"ok": True, **snapshot(connect())})


def do_set(b64):
    if not re.fullmatch(r"[A-Za-z0-9+/=]{4,60000}", b64 or ""):
        raise ValueError("payload no válido")
    data = json.loads(base64.b64decode(b64).decode("utf-8"))
    new_a, new_w = serialize(data.get("areas", []), data.get("walls", []))
    dev = connect()

    # El editor se cargó con un mapa concreto; si el robot ya está en otro, no se escribe nada.
    maps = read_maps(dev)
    if maps["current"] is not None or data.get("map_id") is not None:
        if data.get("map_id") != maps["current"]:
            raise Refuse(
                "map_changed",
                f"El mapa activo del robot ha cambiado (cargaste el {data.get('map_id')}, ahora es el {maps['current']}). "
                "No se ha escrito nada: recarga el editor.",
            )

    cur_a, cur_w = read_raw(dev)
    changed, bk = [], None
    if new_a != cur_a or new_w != cur_w:
        bk = backup(cur_a, cur_w, maps["current"])
    if new_a != cur_a:
        r = call(dev, "set_properties", [{"siid": SIID, "piid": PIID_AREAS, "value": new_a}])
        if r[0].get("code") != 0:
            raise RuntimeError(f"El robot rechazó las zonas (code {r[0].get('code')})")
        changed.append("zonas")
    if new_w != cur_w:
        r = call(dev, "set_properties", [{"siid": SIID, "piid": PIID_WALLS, "value": new_w}])
        if r[0].get("code") != 0:
            raise RuntimeError(f"El robot rechazó las paredes (code {r[0].get('code')})")
        changed.append("paredes")
    time.sleep(2)
    ra, rw = read_raw(dev)
    areas, walls = parse(ra, rw)
    snap = {"areas": areas, "walls": walls, "map": read_maps(dev), "ts": time.strftime("%F %T")}
    out({"ok": True, "changed": changed, "verified": (ra == new_a) and (rw == new_w), "backup": bk, **snap})


def do_switch(arg):
    if not re.fullmatch(r"[0-9]{1,6}", arg or ""):
        raise ValueError("map_id no válido")
    target = int(arg)
    dev = connect()
    maps = read_maps(dev)
    if target not in [m["id"] for m in maps["maps"]]:
        raise Refuse("unknown_map", f"El mapa {target} no está en la lista de mapas del robot.")
    if maps["current"] == target:
        out({"ok": True, "switched": False, **snapshot(dev)})
    status = read_status(dev)
    if status not in SWITCH_OK_STATUS:
        raise Refuse("robot_busy", f"El robot no está parado en la base (estado {status}). Espera a que termine y vuelve a intentarlo.")

    did = getattr(dev, "_s40_did", "") or "s40"
    sent = None
    for form in ([target], [{"piid": PIID_MAP_ID, "value": target}]):
        try:
            r = call(dev, "action", {"did": did, "siid": SIID_MAP, "aiid": AID_SET_MAP, "in": form}, tries=1)
            sent = r
        except RuntimeError as ex:
            sent = {"code": None, "error": str(ex)}
        if not (isinstance(sent, dict) and sent.get("code") == 0):
            continue  # el robot rechazó este formato de la orden: se prueba el otro enseguida
        # orden aceptada: esperar a que el mapa activo cambie
        t0 = time.time()
        while time.time() - t0 < SWITCH_WAIT_S:
            time.sleep(2)
            if read_maps(dev)["current"] == target:
                out({"ok": True, "switched": True, **snapshot(dev)})
        break  # aceptada pero sin efecto: no se insiste con otro formato
    raise Refuse("switch_failed", f"El robot no cambió al mapa {target} (respuesta: {json.dumps(sent)[:200]}). No se ha modificado nada.")


def main():
    try:
        cmd = sys.argv[1] if len(sys.argv) > 1 else ""
        if cmd == "get":
            do_get()
        elif cmd == "set":
            do_set(sys.argv[2] if len(sys.argv) > 2 else "")
        elif cmd == "switch":
            do_switch(sys.argv[2] if len(sys.argv) > 2 else "")
        else:
            out({"ok": False, "error": "uso: get | set <base64> | switch <map_id>"})
    except SystemExit:
        raise
    except Refuse as ex:
        out({"ok": False, "code": ex.code, "error": str(ex)})
    except Exception as ex:  # noqa: BLE001
        out({"ok": False, "error": str(ex)})


if __name__ == "__main__":
    main()
