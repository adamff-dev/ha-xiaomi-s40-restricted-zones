import base64, json, os, subprocess, sys, tempfile, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
tmp = tempfile.mkdtemp(prefix="s40test_")
dev = os.path.join(tmp, "devices-1.json")
json.dump({"data": {"devices": [{"name": "Xiaomi Robot Vacuum S40", "localip": "1.2.3.4", "token": "x" * 32, "did": "42"}]}}, open(dev, "w"))
STATE = os.path.join(tmp, "state.json")
env = dict(os.environ, STUB_STATE=STATE, S40_DEVICES_GLOB=dev, S40_BACKUP_DIR=os.path.join(tmp, "bk"),
           PYTHONPATH=os.path.join(HERE, "stub"))


def reset(**kw):
    s = {
        "current": 1, "status": 9, "switch_mode": "plain",
        "maps": {
            "1": {"areas": [{"id": 0, "fb_attr": 0, "fb_point": [0, 100, 0, 0, 100, 0, 100, 100]}], "walls": [{"id": 0, "wall_points": [1, 2, 3, 4]}]},
            "2": {"areas": [{"id": 0, "fb_attr": 0, "fb_point": [500, 600, 500, 500, 600, 500, 600, 600]}], "walls": []},
            "9": {"areas": [], "walls": [], "temp": 1},
        },
    }
    s.update(kw)
    json.dump(s, open(STATE, "w"))


def run(*args):
    p = subprocess.run([sys.executable, os.path.join(HERE, "..", "scripts", "s40_zones.py"), *args], env=env, capture_output=True, text=True, timeout=120)
    return json.loads(p.stdout.strip().splitlines()[-1]), p.returncode


def b64(o):
    return base64.b64encode(json.dumps(o).encode()).decode()


fails = []


def check(name, cond, extra=""):
    print(("OK   " if cond else "FALLA"), name, extra if not cond else "")
    if not cond:
        fails.append(name)


# 1) lectura: mapa activo y lista (sin el temporal)
reset()
r, rc = run("get")
check("get devuelve mapa activo 1 y 2 mapas (el temporal se ignora)", r["ok"] and r["map"]["current"] == 1 and [m["id"] for m in r["map"]["maps"]] == [1, 2], r)

# 2) escritura con el mapa correcto: aplica y la copia lleva el map_id
areas = r["areas"]; areas[0]["pts"] = [0, 200, 0, 100, 100, 100, 100, 200]
r2, rc = run("set", b64({"map_id": 1, "areas": areas, "walls": r["walls"]}))
bk = os.listdir(os.path.join(tmp, "bk"))
check("set con el mapa correcto escribe y verifica", r2["ok"] and r2["verified"] and r2["changed"] == ["zonas"], r2)
check("la copia de seguridad guarda el map_id", len(bk) == 1 and json.load(open(os.path.join(tmp, "bk", bk[0])))["map_id"] == 1)

# 3) el robot cambia de planta por su cuenta entre la carga y «Aplicar»: no se escribe nada
s = json.load(open(STATE)); s["current"] = 2; json.dump(s, open(STATE, "w"))
before = json.load(open(STATE))["maps"]
r3, rc = run("set", b64({"map_id": 1, "areas": areas, "walls": []}))
check("set se niega si el mapa activo cambió (code map_changed)", (not r3["ok"]) and r3.get("code") == "map_changed" and rc == 1, r3)
check("…y no modifica ninguna planta", json.load(open(STATE))["maps"] == before)
check("…ni crea copia nueva", len(os.listdir(os.path.join(tmp, "bk"))) == 1)

# 4) cambio de planta
reset()
r4, _ = run("switch", "2")
check("switch 2 cambia de planta y devuelve sus zonas", r4["ok"] and r4["switched"] and r4["map"]["current"] == 2 and r4["areas"][0]["pts"][0] == 500, r4)
r4b, _ = run("switch", "2")
check("switch al mapa ya activo no hace nada", r4b["ok"] and r4b["switched"] is False, r4b)

# 5) rechazos
reset(status=4)
r5, rc = run("switch", "2")
check("switch con el robot limpiando se rechaza (robot_busy)", (not r5["ok"]) and r5.get("code") == "robot_busy" and json.load(open(STATE))["current"] == 1, r5)
reset()
r6, _ = run("switch", "9")
check("switch a un mapa temporal/inexistente se rechaza (unknown_map)", (not r6["ok"]) and r6.get("code") == "unknown_map", r6)
r6b, _ = run("switch", "abc")
check("switch con basura se rechaza", not r6b["ok"], r6b)

# 6) formato de la orden: el robot solo acepta {piid, value} -> se prueba el segundo
reset(switch_mode="piid")
r7, _ = run("switch", "2")
check("si rechaza el formato plano, usa el formato {piid,value}", r7["ok"] and r7["switched"], r7)
# 7) el robot rechaza siempre la orden
reset(switch_mode="rejected")
r8, _ = run("switch", "2")
check("si rechaza todos los formatos falla sin tocar nada (switch_failed)", (not r8["ok"]) and r8.get("code") == "switch_failed" and json.load(open(STATE))["current"] == 1, r8)

shutil.rmtree(tmp)
print("\nRESULTADO:", "TODO OK" if not fails else "FALLOS: %s" % fails)
sys.exit(1 if fails else 0)
