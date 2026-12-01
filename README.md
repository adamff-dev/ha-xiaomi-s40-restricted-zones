# Local restricted-zones and virtual-walls editor (Xiaomi Robot Vacuum S40) for Home Assistant

A Home Assistant panel to **create, move, resize and delete** the restricted zones and virtual walls of the
Xiaomi Robot Vacuum S40 (`xiaomi.vacuum.ov81gl`), **entirely over the local network, without using the Xiaomi cloud**.

There is no map background: the S40 only delivers its map through the Xiaomi cloud (see "Limitations"), so the
editor draws zones and walls on a metric grid, in the robot's own coordinate system.

> The panel UI is currently in Spanish.

## How it works

- Zones and walls are two read/write MIOT properties of the robot (JSON strings):
  - `siid 2 / piid 13` (Restricted Sweep Areas) → `{"forbidden_regions":[{"id":0,"fb_attr":0,"fb_point":[x,y, x,y, x,y, x,y]}]}`
  - `siid 2 / piid 14` (Restricted Walls) → `{"restricted_walls":[{"id":0,"wall_points":[x1,y1,x2,y2]}]}`
  - Coordinates are in millimetres. A zone is 4 corners; a wall is 2 endpoints.
- `scripts/s40_zones.py` talks to the robot over UDP/54321 using `python-miio` (already shipped with Home Assistant)
  and reads the robot's IP and token from the local cache of the `xiaomi_miot` integration.
- Home Assistant exposes the script through four `shell_command` services (`s40_zones_get`, `s40_zones_set`,
  `s40_zones_switch`, `s40_zones_map`), and the panel `www/s40-zones-panel.js` calls them over the websocket (`return_response`).

## Requirements

- A recent Home Assistant (`shell_command` must be able to return a response: 2023.7 or newer).
- The [`xiaomi_miot`](https://github.com/al-one/hass-xiaomi-miot) integration with the S40 already added (its cache
  `/config/.storage/xiaomi_miot/devices-*.json` is used to obtain the robot's IP and token).
- `python-miio` available where Home Assistant runs (included in the official image).

## Installation

1. Copy `scripts/s40_zones.py` to `/config/scripts/` and `www/s40-zones-panel.js` to `/config/www/`.
2. Add the contents of `configuration.example.yaml` to your `configuration.yaml` and **restart** Home Assistant.
3. The "S40 Zonas" panel appears in the sidebar (administrators only).

## Usage

- **Select**: drag an item to move it; drag corners/endpoints to reshape it; drag the background to pan; use the
  wheel to zoom. **Delete** removes the selected item.
- **New zone / New wall**: drag on the plane to draw.
- Numeric fields (cm) for millimetre-level adjustments. "Snap to 5 cm" enables grid snapping.
- **Flip Y axis**: in case the plane appears upside down compared with your app.
- **Apply to robot** asks for confirmation, writes, reads back and verifies. Before writing, it saves a copy of the
  previous state in `/config/s40_backups/` (last 30 kept, including the `map_id`).

## Multiple floors

The robot applies zones to the **active map**; the properties carry no map ID. Therefore:

- The panel shows the active map and stores its `map_id` in every backup.
- `set` requires the `map_id` the editor was loaded with and **refuses to write** if the robot is already on another
  map. When you return to the browser tab the panel detects the change: it reloads by itself if you have no pending
  edits, otherwise it warns you.
- With two or more maps a floor selector (`Set Map`) appears. It only acts while the robot is Idle/Charging/Charged
  and there are no pending edits in the editor.

## Map management (create / rename / delete)

The "Maps" section of the panel can create a new map, pause/resume/finish its construction, save, rename and delete
maps, all locally through the robot's MIOT actions (`Start Build Map`, `Set Map Name`, `Delete Map`, ...).

- **Create map**: the robot leaves the dock and explores the house. While it builds, the new map shows up as a
  temporary one (`temp: 1`). When it finishes, the robot **saves it by itself as a new map and makes it the active
  one**; your previous map is kept. Use the floor selector to go back to your map.
- **Delete / rename / save** only work with the robot parked on the dock; deleting needs typing `ELIMINAR`, never
  removes the only saved map, and stores the zones/walls of the active map in `s40_backups/` first.
- **Action parameters**: the robot ignores the plain list form (`"in":[V]`) *with `code 0`*, as if it had worked.
  Parameters must be sent as `"in":[{"piid":N,"value":V}]`, and every operation is verified by reading the state back.

Verified on a real S40 (firmware `4.5.6_0079`): start building a map, resume after a pause (mop removed on purpose),
automatic save and activation of the new map, switching back to the original map (`Set Map`, ~3 s), renaming a map
and deleting the test map. The original map, zones and walls were identical to the pre-test copy afterwards.
Not exercised against the real robot: the `Save Map`, `Pause Build Map` and `Stop Build Map And Gocharge` actions.

## Limitations and unverified points

- **No map background.** The S40 only uploads its (encrypted) map to Xiaomi's storage; locally it only exposes the
  object name. Verified: the spec's query actions, 21 undocumented miIO commands and a full port scan (only UDP/54321
  is open). It has no public root and is not supported by Valetudo.
- **Are zones stored per map? Still unknown.** While a freshly built second map was active, the zones property kept
  returning the first map's zones. It may be a cache, a not-yet-uploaded map, or a global value, so the guard that
  refuses to write when the active map changed is kept as a precaution.
- Leaving the robot with **no zones or walls at all** (writing an empty list) has not been tested.
- Zones that are not axis-aligned rectangles are shown locked (they can only be deleted), so they are not distorted.
- Plane orientation follows the robot's coordinate system; use "Flip Y axis" if needed.
- `shell_command` with `{{ payload }}`: the script validates that the payload is strict base64; still, only Home
  Assistant administrators can call the service.

## Tests

```bash
python3 tests/test_script.py        # script against a simulated robot with several maps (34 cases)
bash tests/run_panel_test.sh        # panel in headless Chrome with a simulated robot (needs Chrome/Chromium)
```

They never touch the real robot: `tests/stub/miio.py` stands in for `python-miio`.

## Layout

```
scripts/s40_zones.py            get | set <base64> | switch <map_id>
www/s40-zones-panel.js          custom panel (custom element)
configuration.example.yaml      block to add to configuration.yaml
tests/                          simulated robot + script and panel tests
```

Made for personal use; no license defined.
