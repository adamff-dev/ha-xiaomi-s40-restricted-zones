"""Robot falso con dos mapas para probar s40_zones.py sin tocar el robot real."""
import json
import os

STATE = os.environ["STUB_STATE"]


def _load():
    return json.load(open(STATE))


def _save(s):
    json.dump(s, open(STATE, "w"))


class Device:
    def __init__(self, ip, token, timeout=6):
        pass

    def send(self, method, params):
        s = _load()
        cur = str(s["current"])
        if method == "get_properties":
            res = []
            for p in params:
                k = (p["siid"], p["piid"])
                if k == (2, 13):
                    v = json.dumps({"forbidden_regions": s["maps"][cur]["areas"]}, separators=(",", ":"))
                elif k == (2, 14):
                    v = json.dumps({"restricted_walls": s["maps"][cur]["walls"]}, separators=(",", ":"))
                elif k == (2, 2):
                    v = s["status"]
                elif k == (10, 5):
                    arr = [
                        {"map_name": m.get("name", ""), "obj_name": "x/%s" % i, "map_id": int(i), "temp": m.get("temp", 0), "is_current": i == cur}
                        for i, m in s["maps"].items()
                    ]
                    v = json.dumps({"index": 1, "map_array": arr}, separators=(",", ":"))
                else:
                    res.append({"siid": p["siid"], "piid": p["piid"], "code": -4001})
                    continue
                res.append({"siid": p["siid"], "piid": p["piid"], "code": 0, "value": v})
            return res
        if method == "set_properties":
            res = []
            for p in params:
                k = (p["siid"], p["piid"])
                if k == (2, 13):
                    s["maps"][cur]["areas"] = json.loads(p["value"])["forbidden_regions"]
                elif k == (2, 14):
                    s["maps"][cur]["walls"] = json.loads(p["value"])["restricted_walls"]
                else:
                    res.append({"code": -1}); continue
                res.append({"siid": p["siid"], "piid": p["piid"], "code": 0})
            _save(s)
            return res
        if method == "action":
            sa = (params["siid"], params["aiid"])
            form = params["in"]
            piid_val = {f["piid"]: f["value"] for f in form if isinstance(f, dict)}  # el formato simple se ignora (como el robot real)
            if sa == (2, 17):      # Start Build Map
                s["status"] = 10
                s["maps"]["254"] = {"areas": [], "walls": [], "temp": 1, "name": ""}
                s["current"] = 254
                _save(s); return {"code": 0, "out": []}
            if sa in ((2, 35), (2, 33), (2, 34)):  # pause / continue / stop+gocharge
                s["status"] = {(2, 35): 18, (2, 33): 10, (2, 34): 9}[sa]
                _save(s); return {"code": 0, "out": []}
            if sa == (10, 4):      # Save Map
                for m in s["maps"].values():
                    if m.get("temp"): m["temp"] = 0
                _save(s); return {"code": 0, "out": []}
            if sa == (10, 6) and 8 in piid_val:  # Set Map Name
                j = json.loads(piid_val[8]); s["maps"][str(j["map_id"])]["name"] = j["map_name"]
                _save(s); return {"code": 0, "out": []}
            if sa == (10, 2) and 6 in piid_val:  # Delete Map
                s["maps"].pop(str(piid_val[6]), None)
                if str(s["current"]) not in s["maps"]:
                    s["current"] = int(sorted(s["maps"], key=int)[0])
                _save(s); return {"code": 0, "out": []}
            if sa in ((10, 4), (10, 6), (10, 2)):
                return {"code": 0, "out": []}
            if sa != (10, 3):
                return {"code": -1}
            form = params["in"]
            mode = s.get("switch_mode", "plain")  # plain | piid | rejected | ignored
            if mode == "ignore_plain":  # comportamiento del robot real
                if form and isinstance(form[0], dict):
                    s["current"] = form[0]["value"]
                _save(s)
                return {"code": 0, "out": []}
            if mode == "rejected":
                return {"code": -9999, "out": []}
            if mode == "plain" and form and isinstance(form[0], int):
                s["current"] = form[0]
            elif mode == "piid" and form and isinstance(form[0], dict):
                s["current"] = form[0]["value"]
            elif mode == "ignored":
                pass
            else:
                return {"code": -9999, "out": []}
            _save(s)
            return {"code": 0, "out": []}
        raise RuntimeError("método no soportado")
