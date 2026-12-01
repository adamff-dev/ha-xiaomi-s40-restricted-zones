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
            if (params["siid"], params["aiid"]) != (10, 3):
                return {"code": -1}
            form = params["in"]
            mode = s.get("switch_mode", "plain")  # plain | piid | rejected | ignored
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
