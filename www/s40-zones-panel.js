/* Editor de zonas prohibidas y paredes virtuales del Xiaomi S40 (100 % local).
 * Panel personalizado de Home Assistant. Habla con el robot a través de los
 * servicios shell_command.s40_zones_get / s40_zones_set (script s40_zones.py).
 * Unidades: milímetros en el sistema de coordenadas del robot; la interfaz usa cm.
 */

// ───────────── Lógica pura (se prueba aparte con Node) ─────────────
const S40 = {
  // Una zona del robot son 4 puntos [x,y]*4. Si es un rectángulo alineado con los ejes
  // la editamos como (x1,y1)-(x2,y2); si no, se marca como bloqueada para no deformarla.
  parseZone(a) {
    const p = a.pts;
    const xs = [p[0], p[2], p[4], p[6]], ys = [p[1], p[3], p[5], p[7]];
    const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
    const corners = [[x1, y1], [x1, y2], [x2, y1], [x2, y2]];
    const pts = [[p[0], p[1]], [p[2], p[3]], [p[4], p[5]], [p[6], p[7]]];
    const rect = corners.every(c => pts.some(q => q[0] === c[0] && q[1] === c[1]));
    return { kind: 'zone', id: a.id, attr: a.attr ?? 0, x1, y1, x2, y2, locked: !rect, raw: p.slice() };
  },
  parseWall(w) {
    const p = w.pts;
    return { kind: 'wall', id: w.id, x1: p[0], y1: p[1], x2: p[2], y2: p[3], locked: false };
  },
  toRobot(items) {
    const areas = [], walls = [];
    for (const it of items) {
      if (it.kind === 'zone') {
        const x1 = Math.min(it.x1, it.x2), x2 = Math.max(it.x1, it.x2);
        const y1 = Math.min(it.y1, it.y2), y2 = Math.max(it.y1, it.y2);
        areas.push({ id: it.id, attr: it.attr ?? 0, pts: it.locked ? it.raw : [x1, y2, x1, y1, x2, y1, x2, y2] });
      } else {
        walls.push({ id: it.id, pts: [it.x1, it.y1, it.x2, it.y2] });
      }
    }
    return { areas, walls };
  },
  nextId(items, kind) {
    return items.filter(i => i.kind === kind).reduce((m, i) => Math.max(m, i.id), -1) + 1;
  },
  distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  },
  STATUS: { 1: 'En reposo', 2: 'Cargando', 3: 'Carga interrumpida', 4: 'Limpiando', 5: 'En pausa', 6: 'Volviendo a la base',
            8: 'Control remoto', 9: 'En la base (cargado)', 10: 'Construyendo mapa', 15: 'Error', 16: 'Limpiando', 17: 'Fregando',
            18: 'Mapa en pausa', 21: 'Volviendo a la base (construyendo mapa)' },
  BUILDING: [10, 18, 21],
  PARKED: [1, 2, 9],
  snap(v, step) { return step > 0 ? Math.round(v / step) * step : Math.round(v); },
  b64(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let s = '';
    bytes.forEach(b => { s += String.fromCharCode(b); });
    return btoa(s);
  },
};
if (typeof module !== 'undefined') module.exports = S40;

// ───────────── Panel ─────────────
const TEMPLATE = `
<style>
  :host { display:block; height:100%; background:var(--primary-background-color); color:var(--primary-text-color);
          font-family:var(--paper-font-body1_-_font-family, Roboto, sans-serif); }
  .top { display:flex; align-items:center; gap:8px; height:56px; padding:0 12px; background:var(--app-header-background-color, var(--primary-color));
         color:var(--app-header-text-color, #fff); box-sizing:border-box; }
  .top h1 { font-size:20px; font-weight:400; margin:0; flex:1; }
  .wrap { display:flex; height:calc(100% - 56px); }
  .stage { flex:1; position:relative; min-width:0; }
  canvas { width:100%; height:100%; display:block; touch-action:none; cursor:crosshair; }
  .side { width:320px; box-sizing:border-box; padding:12px; overflow:auto; border-left:1px solid var(--divider-color);
          background:var(--card-background-color); display:flex; flex-direction:column; gap:12px; }
  @media (max-width:800px) { .wrap { flex-direction:column; } .side { width:auto; border-left:0; border-top:1px solid var(--divider-color); max-height:50%; } }
  .row { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  button { font:inherit; padding:8px 12px; border-radius:8px; border:1px solid var(--divider-color); cursor:pointer;
           background:var(--secondary-background-color); color:var(--primary-text-color); }
  button:hover { filter:brightness(1.08); }
  button.on { background:var(--primary-color); color:#fff; border-color:var(--primary-color); }
  button.primary { background:var(--primary-color); color:#fff; border-color:var(--primary-color); }
  button.danger { background:#c62828; color:#fff; border-color:#c62828; }
  button:disabled { opacity:.45; cursor:not-allowed; }
  h3 { margin:0 0 6px; font-size:14px; font-weight:500; opacity:.8; }
  .fields { display:grid; grid-template-columns:auto 1fr auto 1fr; gap:6px 8px; align-items:center; }
  .fields input { width:100%; box-sizing:border-box; padding:6px; border-radius:6px; border:1px solid var(--divider-color);
                  background:var(--primary-background-color); color:var(--primary-text-color); font:inherit; }
  .muted { opacity:.7; font-size:13px; }
  .status { font-size:13px; padding:8px; border-radius:8px; background:var(--secondary-background-color); min-height:18px; white-space:pre-wrap; }
  .status.err { background:#c62828; color:#fff; }
  .status.ok { background:#2e7d32; color:#fff; }
  .top select { font:inherit; padding:4px 6px; border-radius:6px; }
  .top button { padding:4px 10px; }
  .mapinfo { display:flex; align-items:center; gap:6px; font-size:14px; margin-right:12px; }
  .maprow { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:4px 0; border-bottom:1px solid var(--divider-color); }
  .maprow b { flex:1; min-width:90px; }
  .maprow button, #maps button { padding:4px 8px; font-size:13px; }
  .tag { font-size:11px; padding:1px 6px; border-radius:8px; background:var(--secondary-background-color); }
  .tag.warn { background:#ef6c00; color:#fff; }
  .badge { display:inline-block; padding:2px 8px; border-radius:10px; font-size:12px; background:#ef6c00; color:#fff; }
  label.chk { display:flex; gap:6px; align-items:center; font-size:14px; }
  ul { margin:0; padding-left:18px; font-size:13px; }
</style>
<div class="top"><span id="menu"></span><h1>S40 · Zonas y paredes</h1><span id="mapbox"></span><span id="dirty"></span></div>
<div class="wrap">
  <div class="stage"><canvas id="cv"></canvas></div>
  <div class="side">
    <div>
      <h3>Herramienta</h3>
      <div class="row">
        <button id="t-select" class="on">Seleccionar</button>
        <button id="t-zone">Nueva zona</button>
        <button id="t-wall">Nueva pared</button>
      </div>
      <div class="muted" style="margin-top:6px">Arrastra sobre el plano para crear. En «Seleccionar»: arrastra el elemento para moverlo, las esquinas o extremos para cambiarlo, el fondo para desplazar la vista y la rueda para hacer zoom.</div>
    </div>
    <div id="sel"><h3>Elemento seleccionado</h3><div class="muted">Ninguno</div></div>
    <div>
      <h3>Vista</h3>
      <div class="row">
        <label class="chk"><input type="checkbox" id="snap" checked> Ajustar a 5 cm</label>
        <label class="chk"><input type="checkbox" id="flip"> Invertir eje Y</label>
        <button id="fit">Encuadrar</button>
      </div>
    </div>
    <div id="maps"></div>
    <div>
      <h3>Robot</h3>
      <div class="row">
        <button id="apply" class="primary" disabled>Aplicar al robot</button>
        <button id="discard" disabled>Descartar cambios</button>
        <button id="reload">Recargar</button>
      </div>
    </div>
    <div class="status" id="status">Cargando…</div>
    <div class="muted">Cada «Aplicar» guarda antes una copia del estado anterior en <code>/config/s40_backups</code>. Si cambias el mapa en la app de Xiaomi, pulsa «Recargar».</div>
  </div>
</div>`;

class S40ZonesPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = TEMPLATE;
    this.items = [];
    this.original = '';
    this.sel = null;
    this.tool = 'select';
    this.view = { cx: 0, cy: 0, scale: 0.1 }; // scale = px por mm
    this.drag = null;
    this.busy = false;
    this._loaded = false;
    this.$ = id => this.shadowRoot.getElementById(id);
  }

  set hass(h) {
    this._hass = h;
    if (this._menu) this._menu.hass = h;
    if (!this._loaded) { this._loaded = true; this._init(); }
  }
  set narrow(n) { this._narrow = n; if (this._menu) this._menu.narrow = n; }
  set panel(_) {}
  set route(_) {}

  // ── arranque ──
  _init() {
    try {
      this._menu = document.createElement('ha-menu-button');
      this._menu.hass = this._hass; this._menu.narrow = this._narrow;
      this.$('menu').appendChild(this._menu);
    } catch (e) { /* sin botón de menú */ }
    this.cv = this.$('cv');
    this.ctx = this.cv.getContext('2d');
    try { this.$('flip').checked = localStorage.getItem('s40flip') === '1'; } catch (e) {}
    new ResizeObserver(() => this._resize()).observe(this.cv);
    const c = this.cv;
    c.addEventListener('pointerdown', e => this._down(e));
    c.addEventListener('pointermove', e => this._move(e));
    c.addEventListener('pointerup', e => this._up(e));
    c.addEventListener('pointercancel', e => this._up(e));
    c.addEventListener('wheel', e => this._wheel(e), { passive: false });
    this.shadowRoot.addEventListener('keydown', e => this._key(e));
    this.tabIndex = 0;
    this.addEventListener('keydown', e => this._key(e));
    for (const t of ['select', 'zone', 'wall']) this.$('t-' + t).onclick = () => this._setTool(t);
    this.$('fit').onclick = () => { this._fit(); this._draw(); };
    this.$('flip').onchange = () => {
      try { localStorage.setItem('s40flip', this.$('flip').checked ? '1' : '0'); } catch (e) {}
      this._draw();
    };
    this.$('reload').onclick = () => this._reload(true);
    this.$('discard').onclick = () => this._discard();
    this.$('apply').onclick = () => this._apply();
    document.addEventListener('visibilitychange', () => this._checkMap());
    this._reload(true);
  }

  // ── comunicación con el robot ──
  async _service(service, data) {
    const r = await this._hass.connection.sendMessagePromise({
      type: 'call_service', domain: 'shell_command', service, service_data: data || {}, return_response: true,
    });
    const resp = (r && r.response) || {};
    const out = (resp.stdout || '').trim().split('\n').filter(Boolean).pop();
    if (!out) throw new Error((resp.stderr || 'Sin respuesta del script').toString().slice(0, 300));
    const j = JSON.parse(out);
    if (!j.ok) { const err = new Error(j.error || 'Error desconocido'); err.code = j.code; throw err; }
    return j;
  }
  _load(j) {
    this.items = [...j.areas.map(S40.parseZone), ...j.walls.map(S40.parseWall)];
    this.original = JSON.stringify(S40.toRobot(this.items));
    this.sel = null;
    this.map = j.map || { current: null, maps: [] };
    this.loadedMapId = this.map.current;
    this.status = j.status == null ? this.status : j.status;
  }
  async _reload(fit) {
    if (this.busy) return;
    if (!fit && this._isDirty() && !confirm('Hay cambios sin aplicar. ¿Descartarlos?')) return;
    this._busy(true, 'Leyendo el robot…');
    try {
      const j = await this._service('s40_zones_get');
      this._load(j);
      this._status(`Leído del robot a las ${j.ts.slice(11)}: ${j.areas.length} zonas, ${j.walls.length} paredes.`);
      if (fit) this._fit();
    } catch (e) { this._status('No se pudo leer el robot: ' + e.message, 'err'); }
    this._busy(false); this._refresh();
  }
  async _apply() {
    if (this.busy || !this._isDirty()) return;
    const cur = S40.toRobot(this.items), orig = JSON.parse(this.original);
    const nz = cur.areas.length, nw = cur.walls.length;
    const msg = `Se escribirá en el robot:\n• ${nz} zona(s) prohibida(s) (antes ${orig.areas.length})\n• ${nw} pared(es) (antes ${orig.walls.length})\n\n¿Aplicar?`;
    if (!confirm(msg)) return;
    this._busy(true, 'Escribiendo en el robot…');
    try {
      const j = await this._service('s40_zones_set', { payload: S40.b64({ map_id: this.loadedMapId, ...cur }) });
      this._load(j);
      this._status(j.verified
        ? `Aplicado y verificado (${j.changed.join(' y ') || 'sin cambios'}). Copia previa: ${j.backup || '—'}`
        : 'El robot aceptó la escritura pero al releer los valores no coinciden. Revisa el plano en la app de Xiaomi.', j.verified ? 'ok' : 'err');
    } catch (e) {
      this._status('No se pudo aplicar: ' + e.message + (e.code === 'map_changed' ? '\nTus cambios siguen en pantalla, pero son del mapa anterior: pulsa «Descartar cambios» y «Recargar».' : ''), 'err');
    }
    this._busy(false); this._refresh();
  }
  _discard() {
    if (!this._isDirty()) return;
    const o = JSON.parse(this.original);
    const map = this.map, keep = this.loadedMapId; // descartar no cambia el mapa con el que se cargó el editor
    this._load({ areas: o.areas, walls: o.walls, map });
    this.loadedMapId = keep;
    this._status('Cambios descartados.');
    this._refresh();
  }

  // ── estado de la interfaz ──
  _isDirty() { return JSON.stringify(S40.toRobot(this.items)) !== this.original; }
  _busy(b, msg) {
    this.busy = b;
    if (msg) this._status(msg);
    this.cv.style.pointerEvents = b ? 'none' : '';
  }
  _status(t, cls) { const s = this.$('status'); s.textContent = t; s.className = 'status' + (cls ? ' ' + cls : ''); }
  _setTool(t) {
    this.tool = t;
    for (const k of ['select', 'zone', 'wall']) this.$('t-' + k).classList.toggle('on', k === t);
    this.cv.style.cursor = t === 'select' ? 'default' : 'crosshair';
  }
  _refresh() {
    const dirty = this._isDirty();
    this.$('apply').disabled = this.busy || !dirty;
    this.$('discard').disabled = this.busy || !dirty;
    this.$('reload').disabled = this.busy;
    this.$('dirty').innerHTML = dirty ? '<span class="badge">cambios sin aplicar</span>' : '';
    this._renderMap();
    this._renderMaps();
    this._renderSel();
    this._draw();
  }
  _mapName(m) { return m.name ? `${m.name} (mapa ${m.id})` : `Mapa ${m.id}`; }
  _renderMap() {
    const box = this.$('mapbox');
    const m = this.map;
    if (!m || !m.maps || !m.maps.length) { box.innerHTML = ''; return; }
    const cur = m.maps.find(x => x.id === this.loadedMapId);
    const label = cur ? this._mapName(cur) : (this.loadedMapId == null ? 'sin mapa activo' : 'Mapa ' + this.loadedMapId);
    if (m.maps.length < 2) { box.innerHTML = `<span class="mapinfo">Editando: <b>${label}</b></span>`; return; }
    const opts = m.maps.map(x => `<option value="${x.id}" ${x.id === this.loadedMapId ? 'selected' : ''}>${this._mapName(x)}</option>`).join('');
    box.innerHTML = `<span class="mapinfo">Planta: <select id="mapsel">${opts}</select><button id="mapgo">Cambiar</button></span>`;
    this.$('mapgo').onclick = () => this._switchMap(parseInt(this.$('mapsel').value, 10));
    this.$('mapsel').disabled = this.$('mapgo').disabled = this.busy;
  }
  async _switchMap(id) {
    if (this.busy || id === this.loadedMapId) return;
    if (this._isDirty()) { this._status('Aplica o descarta los cambios antes de cambiar de planta.', 'err'); return; }
    const to = this.map.maps.find(x => x.id === id);
    if (!confirm(`El robot cambiará su mapa activo a «${to ? this._mapName(to) : id}».\nSolo es posible con el robot parado en la base. ¿Continuar?`)) { this._refresh(); return; }
    this._busy(true, 'Cambiando de planta… (puede tardar hasta 20 s)');
    try {
      const j = await this._service('s40_zones_switch', { map_id: id });
      this._load(j);
      this._status(`Mapa activo: ${j.map.current}. ${j.areas.length} zonas, ${j.walls.length} paredes.`, 'ok');
      this._fit();
    } catch (e) { this._status('No se pudo cambiar de planta: ' + e.message, 'err'); }
    this._busy(false); this._refresh();
  }
  // Si el robot cambia solo de mapa mientras el panel está abierto, se detecta al volver a la pestaña
  // (y cada 10 s mientras construye un mapa).
  async _checkMap() {
    if (this.busy || document.hidden || !this._hass) return;
    try {
      const j = await this._service('s40_zones_get');
      this.status = j.status; this.map = j.map || this.map;
      if (j.map && j.map.current !== this.loadedMapId) {
        if (this._isDirty()) {
          this._status('El robot ha cambiado de mapa. Tus cambios son del mapa anterior: descártalos y recarga antes de aplicar nada.', 'err');
        } else { this._load(j); this._fit(); this._status(`El robot cambió al mapa ${j.map.current}; plano recargado.`); }
      }
      this._refresh();
    } catch (e) { /* sin conexión: no se avisa */ }
  }
  _building() { return S40.BUILDING.includes(this.status); }
  _parked() { return S40.PARKED.includes(this.status); }
  _syncPoll() {
    const need = this._building();
    if (need && !this._poll) this._poll = setInterval(() => this._checkMap(), 10000);
    if (!need && this._poll) { clearInterval(this._poll); this._poll = null; }
  }
  _renderMaps() {
    const box = this.$('maps');
    if (!this.map) { box.innerHTML = ''; return; }
    const all = [...(this.map.maps || []), ...(this.map.temp || []).map(m => ({ ...m, temp: true }))];
    const st = S40.STATUS[this.status] || (this.status == null ? '—' : 'estado ' + this.status);
    const bld = this._building(), parked = this._parked(), temp = (this.map.temp || []).length > 0;
    const rows = all.map(m => `<div class="maprow"><b>${this._mapName(m)}</b>
        ${m.temp ? '<span class="tag warn">sin guardar</span>' : ''}${m.id === this.map.current ? '<span class="tag">activo</span>' : ''}
        ${m.temp ? `<button data-mapop="save" data-id="${m.id}" ${parked ? '' : 'disabled'}>Guardar</button>` : ''}
        <button data-mapop="rename" data-id="${m.id}" ${parked ? '' : 'disabled'}>Nombrar</button>
        <button data-mapop="delete" data-id="${m.id}" class="danger" ${parked ? '' : 'disabled'}>Eliminar</button></div>`).join('');
    box.innerHTML = `<h3>Mapas <span class="muted">· robot: ${st}</span></h3>${rows || '<div class="muted">Sin mapas</div>'}
      <div class="row" style="margin-top:8px">
        ${bld ? `<button data-mapop="build_pause" ${this.status === 18 ? 'disabled' : ''}>Pausar</button>
                 <button data-mapop="build_continue" ${this.status === 10 ? 'disabled' : ''}>Continuar</button>
                 <button data-mapop="build_stop" class="danger">Terminar y volver a la base</button>`
              : `<button data-mapop="build_start" ${parked && !temp ? '' : 'disabled'}>Crear mapa nuevo</button>`}
      </div>${bld ? '<div class="muted" style="margin-top:6px">Construyendo el mapa: no muevas el robot ni le quites la mopa. Esta sección se actualiza sola; al terminar el mapa nuevo quedará activo.</div>' : ''}`;
    this._syncPoll();
  }
  async _mapOp(op, id) {
    if (this.busy) return;
    if (this._isDirty()) { this._status('Aplica o descarta los cambios del editor antes de gestionar mapas.', 'err'); return; }
    const m = this.map && [...this.map.maps, ...this.map.temp].find(x => x.id === id);
    const nm = m ? this._mapName(m) : '';
    const data = { op };
    let msg = 'Enviando orden al robot…';
    if (op === 'build_start') {
      if (!confirm('El robot saldrá de la base y recorrerá la casa explorando para construir un mapa nuevo (puede tardar 10-20 min).\n\n• Retira cables y obstáculos y no lo muevas.\n• No retires la mopa ni el depósito mientras trabaja: se pausa.\n• Al terminar, el robot guarda el mapa nuevo solo y lo ACTIVA; para volver al tuyo usa el selector «Planta».\n• Tu mapa actual no se borra.\n\n¿Empezar?')) return;
      msg = 'Iniciando la construcción del mapa…';
    } else if (op === 'build_stop') {
      if (!confirm('Se interrumpe la construcción y el robot vuelve a la base. El mapa parcial puede quedar como mapa nuevo o sin guardar; podrás eliminarlo desde esta sección. ¿Continuar?')) return;
    } else if (op === 'save') {
      if (!confirm(`Guardar «${nm}» como mapa definitivo?`)) return;
      data.map_id = id; msg = 'Guardando el mapa…';
    } else if (op === 'rename') {
      const n = prompt(`Nuevo nombre para ${nm} (1-32 caracteres):`, m && m.name || '');
      if (n == null) return;
      data.map_id = id; data.name = n.trim(); msg = 'Cambiando el nombre…';
    } else if (op === 'delete') {
      if (!confirm(`Se va a ELIMINAR «${nm}» del robot. Esto no se puede deshacer.\n\nSi no hay copia reciente, perderás el mapa y sus zonas.`)) return;
      const w = prompt('Para confirmar, escribe ELIMINAR en mayúsculas:');
      if (w !== 'ELIMINAR') { this._status('Eliminación cancelada.'); return; }
      data.map_id = id; msg = 'Eliminando el mapa…';
    }
    this._busy(true, msg);
    try {
      const j = await this._service('s40_zones_map', { payload: S40.b64(data) });
      this._load(j);
      if (j.map.current !== this.loadedMapId) this._fit();
      this._status(`Hecho (${op}).` + (j.backup ? ` Copia de zonas: ${j.backup}.` : ''), 'ok');
      this._fit();
    } catch (e) { this._status('No se pudo completar la operación: ' + e.message, 'err'); await this._checkMapSilently(); }
    this._busy(false); this._refresh();
  }
  async _checkMapSilently() { try { const j = await this._service('s40_zones_get'); this.status = j.status; this.map = j.map || this.map; } catch (e) {} }
  _label(it) { return (it.kind === 'zone' ? 'Zona ' : 'Pared ') + it.id; }
  _renderSel() {
    const box = this.$('sel');
    const it = this.sel;
    if (!it || !this.items.includes(it)) {
      this.sel = null;
      box.innerHTML = '<h3>Elemento seleccionado</h3><div class="muted">Ninguno</div>' + this._listHtml();
      return;
    }
    const cm = v => (v / 10).toString();
    const lab = it.kind === 'zone' ? ['x1', 'y1', 'x2', 'y2'] : ['x1', 'y1', 'x2', 'y2'];
    let info = '';
    if (it.kind === 'zone') info = `${(Math.abs(it.x2 - it.x1) / 10).toFixed(1)} × ${(Math.abs(it.y2 - it.y1) / 10).toFixed(1)} cm`;
    else info = `longitud ${(Math.hypot(it.x2 - it.x1, it.y2 - it.y1) / 10).toFixed(1)} cm`;
    box.innerHTML = `<h3>${this._label(it)} <span class="muted">· ${info}</span></h3>` +
      (it.locked ? '<div class="muted">Esta zona no es un rectángulo recto; solo se puede mover o borrar desde la app de Xiaomi.</div>' : `
      <div class="fields">
        ${lab.map(k => `<label>${k} (cm)</label><input data-k="${k.replace('x', 'x').replace('y', 'y')}" type="number" step="0.1" value="${cm(it[k])}">`).join('')}
      </div>`) +
      '<div class="row" style="margin-top:8px"><button id="del" class="danger">Eliminar</button></div>' + this._listHtml();
    box.querySelectorAll('input[data-k]').forEach(inp => {
      inp.onchange = () => {
        const v = Math.round(parseFloat(inp.value) * 10);
        if (Number.isFinite(v)) { it[inp.dataset.k] = v; this._refresh(); }
      };
    });
    const del = box.querySelector('#del');
    if (del) del.onclick = () => this._delete();
  }
  _listHtml() {
    if (!this.items.length) return '<div class="muted" style="margin-top:8px">No hay zonas ni paredes.</div>';
    const li = this.items.map((it, i) => `<li data-i="${i}" style="cursor:pointer;${it === this.sel ? 'font-weight:600' : ''}">${this._label(it)}</li>`).join('');
    return `<div style="margin-top:8px"><h3>Elementos</h3><ul>${li}</ul></div>`;
  }
  _delete() {
    if (!this.sel) return;
    this.items = this.items.filter(i => i !== this.sel);
    this.sel = null;
    this._refresh();
  }
  _key(e) {
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) { e.preventDefault(); this._delete(); }
    if (e.key === 'Escape') { this._setTool('select'); this.drag = null; this._draw(); }
  }

  // ── geometría de la vista ──
  _resize() {
    const r = this.cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.cv.width = Math.max(1, Math.round(r.width * dpr));
    this.cv.height = Math.max(1, Math.round(r.height * dpr));
    this.W = r.width; this.H = r.height; this.dpr = dpr;
    this._draw();
  }
  _fy() { return this.$('flip').checked ? -1 : 1; }
  // mundo (mm) → pantalla (px css). Con eje Y normal, +y va hacia arriba.
  _toScreen(x, y) {
    const v = this.view, f = this._fy();
    return [this.W / 2 + (x - v.cx) * v.scale, this.H / 2 - f * (y - v.cy) * v.scale];
  }
  _toWorld(px, py) {
    const v = this.view, f = this._fy();
    return [v.cx + (px - this.W / 2) / v.scale, v.cy - f * (py - this.H / 2) / v.scale];
  }
  _fit() {
    let x1 = -1500, y1 = -1500, x2 = 1500, y2 = 1500;
    for (const it of this.items) {
      x1 = Math.min(x1, it.x1, it.x2); x2 = Math.max(x2, it.x1, it.x2);
      y1 = Math.min(y1, it.y1, it.y2); y2 = Math.max(y2, it.y1, it.y2);
    }
    const w = this.W || 800, h = this.H || 600, m = 600;
    this.view.cx = (x1 + x2) / 2; this.view.cy = (y1 + y2) / 2;
    this.view.scale = Math.min(w / (x2 - x1 + 2 * m), h / (y2 - y1 + 2 * m));
  }
  _snapV(v) { return S40.snap(v, this.$('snap').checked ? 50 : 1); }

  // ── dibujo ──
  _draw() {
    if (!this.ctx || !this.W) return;
    const g = this.ctx, cs = getComputedStyle(this);
    const txt = cs.getPropertyValue('--primary-text-color').trim() || '#222';
    const bg = cs.getPropertyValue('--primary-background-color').trim() || '#fff';
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = bg; g.fillRect(0, 0, this.W, this.H);
    // cuadrícula
    const sc = this.view.scale;
    const step = sc * 1000 > 30 ? 1000 : 5000;
    const [wx0, wy0] = this._toWorld(0, 0), [wx1, wy1] = this._toWorld(this.W, this.H);
    const xa = Math.min(wx0, wx1), xb = Math.max(wx0, wx1), ya = Math.min(wy0, wy1), yb = Math.max(wy0, wy1);
    g.lineWidth = 1; g.font = '11px sans-serif'; g.fillStyle = txt;
    g.globalAlpha = 0.18; g.strokeStyle = txt;
    for (let x = Math.ceil(xa / step) * step; x <= xb; x += step) { const [sx] = this._toScreen(x, 0); g.beginPath(); g.moveTo(sx, 0); g.lineTo(sx, this.H); g.stroke(); }
    for (let y = Math.ceil(ya / step) * step; y <= yb; y += step) { const [, sy] = this._toScreen(0, y); g.beginPath(); g.moveTo(0, sy); g.lineTo(this.W, sy); g.stroke(); }
    g.globalAlpha = 0.6;
    for (let x = Math.ceil(xa / step) * step; x <= xb; x += step) { const [sx] = this._toScreen(x, 0); g.fillText((x / 1000) + ' m', sx + 3, this.H - 4); }
    for (let y = Math.ceil(ya / step) * step; y <= yb; y += step) { const [, sy] = this._toScreen(0, y); g.fillText((y / 1000) + ' m', 4, sy - 3); }
    // origen
    g.globalAlpha = 0.9; g.strokeStyle = '#1976d2'; g.lineWidth = 2;
    const [ox, oy] = this._toScreen(0, 0);
    g.beginPath(); g.moveTo(ox - 9, oy); g.lineTo(ox + 9, oy); g.moveTo(ox, oy - 9); g.lineTo(ox, oy + 9); g.stroke();
    g.fillStyle = '#1976d2'; g.fillText('0,0', ox + 8, oy - 8);
    g.globalAlpha = 1;
    // elementos
    for (const it of this.items) this._drawItem(g, it, it === this.sel);
    if (this.drag && this.drag.mode === 'create') this._drawItem(g, this.drag.item, true, true);
    // brújula Y
    g.fillStyle = txt; g.globalAlpha = 0.7;
    g.fillText(this._fy() === 1 ? '↑ +y' : '↓ +y', this.W - 48, 16);
    g.globalAlpha = 1;
  }
  _drawItem(g, it, selected, ghost) {
    const a = this._toScreen(it.x1, it.y1), b = this._toScreen(it.x2, it.y2);
    if (it.kind === 'zone') {
      const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(a[0] - b[0]), h = Math.abs(a[1] - b[1]);
      g.fillStyle = it.locked ? 'rgba(158,158,158,.35)' : 'rgba(229,57,53,.28)';
      g.strokeStyle = selected ? '#ffb300' : '#e53935';
      g.lineWidth = selected ? 3 : 2;
      if (ghost) g.setLineDash([6, 4]);
      if (it.locked) {
        g.beginPath();
        for (let i = 0; i < 4; i++) {
          const [sx, sy] = this._toScreen(it.raw[2 * i], it.raw[2 * i + 1]);
          if (i) g.lineTo(sx, sy); else g.moveTo(sx, sy);
        }
        g.closePath(); g.fill(); g.stroke();
      } else { g.fillRect(x, y, w, h); g.strokeRect(x, y, w, h); }
      g.setLineDash([]);
      g.fillStyle = g.strokeStyle; g.font = '12px sans-serif';
      if (!ghost) g.fillText('Z' + it.id, x + 4, y + 14);
      if (selected && !it.locked) this._handles(g, [[a[0], a[1]], [a[0], b[1]], [b[0], a[1]], [b[0], b[1]]]);
    } else {
      g.strokeStyle = selected ? '#ffb300' : '#fb8c00';
      g.lineWidth = selected ? 5 : 4; g.lineCap = 'round';
      if (ghost) g.setLineDash([6, 4]);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      g.setLineDash([]);
      g.fillStyle = g.strokeStyle; g.font = '12px sans-serif';
      if (!ghost) g.fillText('P' + it.id, (a[0] + b[0]) / 2 + 6, (a[1] + b[1]) / 2 - 6);
      if (selected) this._handles(g, [a, b]);
    }
  }
  _handles(g, pts) {
    for (const [x, y] of pts) {
      g.fillStyle = '#fff'; g.strokeStyle = '#ffb300'; g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }

  // ── interacción ──
  _pos(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  _hit(px, py) {
    const R = 11;
    const s = this.sel;
    if (s && !s.locked) {
      // tiradores del elemento seleccionado
      if (s.kind === 'zone') {
        const cs = [['x1', 'y1'], ['x1', 'y2'], ['x2', 'y1'], ['x2', 'y2']];
        for (const [kx, ky] of cs) {
          const [sx, sy] = this._toScreen(s[kx], s[ky]);
          if (Math.hypot(px - sx, py - sy) <= R) return { it: s, part: 'corner', kx, ky };
        }
      } else {
        for (const n of ['1', '2']) {
          const [sx, sy] = this._toScreen(s['x' + n], s['y' + n]);
          if (Math.hypot(px - sx, py - sy) <= R) return { it: s, part: 'end', n };
        }
      }
    }
    // paredes primero (son finas), luego zonas de la más pequeña a la mayor
    for (const it of [...this.items].reverse()) {
      if (it.kind !== 'wall') continue;
      const a = this._toScreen(it.x1, it.y1), b = this._toScreen(it.x2, it.y2);
      if (S40.distToSegment(px, py, a[0], a[1], b[0], b[1]) <= 9) return { it, part: 'body' };
    }
    const zones = this.items.filter(i => i.kind === 'zone').sort((p, q) => Math.abs((p.x2 - p.x1) * (p.y2 - p.y1)) - Math.abs((q.x2 - q.x1) * (q.y2 - q.y1)));
    const [wx, wy] = this._toWorld(px, py);
    for (const it of zones) {
      if (wx >= Math.min(it.x1, it.x2) && wx <= Math.max(it.x1, it.x2) && wy >= Math.min(it.y1, it.y2) && wy <= Math.max(it.y1, it.y2)) return { it, part: 'body' };
    }
    return null;
  }
  _down(e) {
    if (this.busy) return;
    try { this.cv.setPointerCapture(e.pointerId); } catch (err) { /* evento sin puntero activo */ }
    this.focus();
    const [px, py] = this._pos(e), [wx, wy] = this._toWorld(px, py);
    if (this.tool === 'zone' || this.tool === 'wall') {
      const x = this._snapV(wx), y = this._snapV(wy);
      const kind = this.tool;
      const item = { kind, id: S40.nextId(this.items, kind), attr: 0, x1: x, y1: y, x2: x, y2: y, locked: false };
      this.drag = { mode: 'create', item };
      return;
    }
    const h = this._hit(px, py);
    if (h) {
      this.sel = h.it;
      this.drag = { mode: h.part, h, start: [wx, wy], orig: { x1: h.it.x1, y1: h.it.y1, x2: h.it.x2, y2: h.it.y2 }, moved: false };
      this._renderSel(); this._draw();
    } else {
      this.sel = null;
      this.drag = { mode: 'pan', last: [px, py] };
      this._renderSel(); this._draw();
    }
  }
  _move(e) {
    const d = this.drag;
    if (!d) return;
    const [px, py] = this._pos(e), [wx, wy] = this._toWorld(px, py);
    if (d.mode === 'create') { d.item.x2 = this._snapV(wx); d.item.y2 = this._snapV(wy); this._draw(); return; }
    if (d.mode === 'pan') {
      const f = this._fy();
      this.view.cx -= (px - d.last[0]) / this.view.scale;
      this.view.cy += f * (py - d.last[1]) / this.view.scale;
      d.last = [px, py]; this._draw(); return;
    }
    const it = d.h.it;
    if (d.mode === 'body') {
      if (it.locked) return;
      const dx = this._snapV(wx - d.start[0]), dy = this._snapV(wy - d.start[1]);
      it.x1 = d.orig.x1 + dx; it.x2 = d.orig.x2 + dx; it.y1 = d.orig.y1 + dy; it.y2 = d.orig.y2 + dy;
    } else if (d.mode === 'corner') {
      it[d.h.kx] = this._snapV(wx); it[d.h.ky] = this._snapV(wy);
    } else if (d.mode === 'end') {
      it['x' + d.h.n] = this._snapV(wx); it['y' + d.h.n] = this._snapV(wy);
    }
    d.moved = true;
    this._draw();
  }
  _up(e) {
    const d = this.drag; this.drag = null;
    if (!d) return;
    if (d.mode === 'create') {
      const it = d.item, big = it.kind === 'zone'
        ? Math.abs(it.x2 - it.x1) >= 50 && Math.abs(it.y2 - it.y1) >= 50
        : Math.hypot(it.x2 - it.x1, it.y2 - it.y1) >= 50;
      if (big) { this.items.push(it); this.sel = it; this._setTool('select'); }
    }
    this._refresh();
  }
  _wheel(e) {
    e.preventDefault();
    const [px, py] = this._pos(e), before = this._toWorld(px, py);
    const k = Math.exp(-e.deltaY * 0.0015);
    this.view.scale = Math.max(0.01, Math.min(2, this.view.scale * k));
    const after = this._toWorld(px, py), f = this._fy();
    this.view.cx += before[0] - after[0];
    this.view.cy += before[1] - after[1];
    this._draw();
  }
}

// la lista de elementos permite seleccionar con un clic
S40ZonesPanel.prototype.connectedCallback = function () {
  this.shadowRoot.addEventListener('click', e => {
    const mb = e.target.closest && e.target.closest('[data-mapop]');
    if (mb && !mb.disabled) { this._mapOp(mb.dataset.mapop, mb.dataset.id == null ? null : parseInt(mb.dataset.id, 10)); return; }
    const li = e.target.closest && e.target.closest('li[data-i]');
    if (li) { this.sel = this.items[+li.dataset.i]; this._renderSel(); this._draw(); }
  });
};

customElements.define('s40-zones-panel', S40ZonesPanel);
