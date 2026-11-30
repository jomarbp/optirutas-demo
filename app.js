/* OptiRutas · demo web.
 * Reproduce en el navegador las reglas del motor en Python (frecuencia, prioridad, zonas, días)
 * y resuelve las rutas con una heurística (inserción más barata + 2-opt + reubicación).
 * La solución de Google OR-Tools (calculada en Python) se muestra como referencia exacta. */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r2 = x => Math.round(x * 100) / 100;
const fmt = (x, d = 0) => Number(x).toLocaleString("es-PE", { minimumFractionDigits: d, maximumFractionDigits: d });
const toMin = h => { const [a, b] = h.split(":").map(Number); return a * 60 + b; };
const toHora = m => { m = Math.round(m); return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const VCOL = ["var(--v1)", "var(--v2)", "var(--v3)", "var(--v4)"];
const VHEX = () => VCOL.map(v => getComputedStyle(document.documentElement).getPropertyValue(v.slice(4, -1)).trim());
const PESO_NOMBRE = { ventas_mensuales: "Ventas", dias_sin_visita: "Días sin visita", incidencias_abiertas: "Incidencias", cliente_nuevo: "Cliente nuevo", tendencia_demanda: "Tendencia demanda", potencial: "Potencial" };
const PESO_COLOR = { ventas_mensuales: "#0b63c4", dias_sin_visita: "#f0682a", incidencias_abiertas: "#c2185b", cliente_nuevo: "#12805c", tendencia_demanda: "#8b3fd9", potencial: "#0f9fb0" };

let D, BASE, cfg, clientes, estado = { motor: "ortools", dia: 0, cliente: null, ordenPri: "puntaje", ordenAud: null };
let mapa, capa;

/* ---------------- carga ---------------- */
fetch("data.json").then(r => r.json()).then(datos => {
  D = datos;
  BASE = JSON.parse(JSON.stringify(D.config));
  cfg = JSON.parse(JSON.stringify(BASE));
  clientes = D.clientes.map(c => {
    const s = D.series[c.id];
    const out = { ...c, ini: toMin(c.ventana_inicio), fin: toMin(c.ventana_fin) };
    if (s) {
      const m = mean(s.pronostico);
      out.ventas_mensuales_pronosticadas = r2(m * 52 / 12);
      const base = mean(s.historia.slice(-4));
      out.crecimiento_pronosticado = base ? Math.round((m / base - 1) * 10000) / 10000 : 0;
    }
    return out;
  });
  $("#hash").textContent = "Configuración base sha256 " + D.config_sha256.slice(0, 12) + "…";
  iniciarMapa(); armarControles(); armarPronostico();
  recalcular();
}).catch(() => { document.querySelector("main").insertAdjacentHTML("afterbegin", '<div class="notice w" style="margin-top:20px">No se pudo cargar data.json. Abre la página desde un servidor (GitHub Pages o «python -m http.server»).</div>'); });

/* ---------------- reglas (espejo de optirutas/reglas.py) ---------------- */
const OPS = { "==": (a, b) => a === b, "!=": (a, b) => a !== b, ">": (a, b) => a > b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, "<=": (a, b) => a <= b, "en": (a, b) => b.includes(a) };
const cumple = (si, c) => (c[si.campo] === undefined || c[si.campo] === null) ? false : OPS[si.op](c[si.campo], si.valor);
const campoVentas = () => (cfg.segmentacion || {}).campo_ventas || "ventas_mensuales";
const segmentoDe = c => { const v = c[campoVentas()] ?? c.ventas_mensuales; return [...cfg.segmentos].sort((a, b) => b.ventas_min - a.ventas_min).find(s => v >= s.ventas_min); };

function frecuencia(c) {
  const seg = segmentoDe(c), niveles = [...cfg.niveles_frecuencia].sort((a, b) => a - b);
  let f = seg.visitas_por_semana; const d = { id: c.id, segmento: seg.nombre, base: f, reglasF: [], suspendido: false };
  for (const r of cfg.reglas_frecuencia) {
    if (r.activa === false || !cumple(r.si, c)) continue;
    const a = r.accion, antes = f;
    if (a.suspender) { f = 0; d.suspendido = true; }
    if (a.subir_nivel && f > 0) { const i = niveles.indexOf(f); f = niveles[Math.min((i < 0 ? 0 : i) + a.subir_nivel, niveles.length - 1)]; }
    if (a.minimo_por_semana && !d.suspendido) f = Math.max(f, a.minimo_por_semana);
    d.reglasF.push(`${r.id} (${antes}→${f}/sem): ${r.descripcion}`);
  }
  d.frecuencia = f; return d;
}

function evaluar() {
  const t = cfg.prioridad.topes, pesos = cfg.prioridad.pesos, campo = campoVentas();
  const ventas = clientes.map(c => c[campo] ?? c.ventas_mensuales), vmin = Math.min(...ventas), vmax = Math.max(...ventas), rango = (vmax - vmin) || 1;
  const tt = t.tendencia_demanda ?? 0.3, total = Object.values(pesos).reduce((a, b) => a + b, 0) || 1;
  const dec = {};
  clientes.forEach((c, i) => {
    const crec = Math.max(-tt, Math.min(tt, c.crecimiento_pronosticado ?? 0));
    const vars = {
      ventas_mensuales: (ventas[i] - vmin) / rango,
      tendencia_demanda: (crec + tt) / (2 * tt),
      dias_sin_visita: Math.min(c.dias_sin_visita, t.dias_sin_visita) / t.dias_sin_visita,
      incidencias_abiertas: Math.min(c.incidencias_abiertas, t.incidencias_abiertas) / t.incidencias_abiertas,
      cliente_nuevo: c.antiguedad_dias < t.dias_cliente_nuevo ? 1 : 0,
      potencial: c.potencial,
    };
    const d = frecuencia(c);
    d.comp = {}; for (const k in pesos) d.comp[k] = r2(100 * pesos[k] * vars[k] / total);
    d.puntaje = r2(Object.values(d.comp).reduce((a, b) => a + b, 0));
    d.reglasP = []; d.obligatoria = false;
    for (const r of cfg.reglas_prioridad) {
      if (r.activa === false || !cumple(r.si, c)) continue;
      if ("fijar_puntaje" in r.accion) d.puntaje = r.accion.fijar_puntaje;
      if (r.accion.obligatoria) d.obligatoria = true;
      d.reglasP.push(`${r.id}: ${r.descripcion}`);
    }
    dec[c.id] = d;
  });
  return dec;
}

/* ---------------- plan periódico (espejo de planificador.py) ---------------- */
const servicio = c => segmentoDe(c).minutos_servicio;

function zonificar(dec) {
  const dep = cfg.deposito, nz = cfg.zonas.dias_por_zona.length, TAU = 2 * Math.PI;
  const act = clientes.filter(c => dec[c.id].frecuencia > 0);
  if (!act.length) return {};
  const ang = {}; act.forEach(c => ang[c.id] = ((Math.atan2(c.lat - dep.lat, c.lon - dep.lon) % TAU) + TAU) % TAU);
  let orden = [...act].sort((a, b) => ang[a.id] - ang[b.id]);
  let mejor = [-1, -1];
  orden.forEach((c, i) => { const g = ((ang[orden[(i + 1) % orden.length].id] - ang[c.id]) % TAU + TAU) % TAU; if (g > mejor[0] || (g === mejor[0] && i > mejor[1])) mejor = [g, i]; });
  const ini = (mejor[1] + 1) % orden.length; orden = orden.slice(ini).concat(orden.slice(0, ini));
  const carga = {}; orden.forEach(c => carga[c.id] = servicio(c) * dec[c.id].frecuencia);
  const obj = Object.values(carga).reduce((a, b) => a + b, 0) / nz;
  const z = {}; let zona = 0, acc = 0;
  for (const c of orden) { if (acc >= obj * (zona + 1) && zona < nz - 1) zona++; z[c.id] = zona; acc += carga[c.id]; }
  return z;
}

function asignarDias(dec, zonas) {
  const dias = cfg.horizonte.dias, S = cfg.horizonte.semanas, nd = dias.length;
  const pares = cfg.zonas.dias_por_zona.map(p => p.map(d => dias.indexOf(d)));
  const carga = Array(nd * S).fill(0), asig = {};
  const occ = d => Array.from({ length: S }, (_, s) => s * nd + d);
  const act = clientes.map((c, i) => [c, i]).filter(([c]) => c.id in zonas);
  act.sort(([a, ia], [b, ib]) => { const da = dec[a.id], db = dec[b.id];
    return (da.obligatoria === db.obligatoria ? 0 : da.obligatoria ? -1 : 1) || (db.frecuencia - da.frecuencia) || (servicio(b) - servicio(a)) || (ia - ib); });
  for (const [c] of act) {
    const d = dec[c.id], par = pares[zonas[c.id]], sv = servicio(c); let el;
    if (d.frecuencia >= par.length) el = par.flatMap(occ);
    else if (d.frecuencia >= 1) {
      const op = [...par].sort((a, b) => (occ(a).reduce((s, o) => s + carga[o], 0) - occ(b).reduce((s, o) => s + carga[o], 0)) || (a - b));
      el = op.slice(0, Math.floor(d.frecuencia)).flatMap(occ);
    } else {
      const tot = Math.round(d.frecuencia * S); let cand = par.flatMap(occ).sort((a, b) => a - b);
      if (!d.obligatoria) cand.sort((a, b) => (carga[a] - carga[b]) || (a - b));
      el = cand.slice(0, tot).sort((a, b) => a - b);
    }
    el.forEach(o => carga[o] += sv); asig[c.id] = el.sort((a, b) => a - b);
  }
  return asig;
}
const nombreDia = i => `Sem ${Math.floor(i / cfg.horizonte.dias.length) + 1} · ${cfg.horizonte.dias[i % cfg.horizonte.dias.length]}`;

/* ---------------- ruteo en el navegador ---------------- */
function hav(a, b, c, d) { const R = 6371, p1 = a * Math.PI / 180, p2 = c * Math.PI / 180, dp = p2 - p1, dl = (d - b) * Math.PI / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }

function resolverDia(visitas) {
  const f = cfg.flota, o = cfg.optimizacion, nv = f.vendedores_por_dia, ini = toMin(f.inicio_jornada), fin = toMin(f.fin_jornada);
  const pts = [[cfg.deposito.lat, cfg.deposito.lon], ...visitas.map(v => [v.lat, v.lon])];
  const km = pts.map(a => pts.map(b => hav(a[0], a[1], b[0], b[1]) * f.factor_ruta));
  const tt = km.map(r => r.map(x => Math.round(x / f.velocidad_kmh * 60)));
  const espera = o.espera_maxima_min, coef = o.coef_balance_vendedores;
  // Como en la dimensión «Tiempo» de OR-Tools: la espera (slack) puede repartirse entre tramos,
  // con un máximo de `espera` minutos en cada uno, sin pasar la hora límite de inicio de cada visita.
  const sim = ruta => { const ini0 = [], slack = [], tarde = [], prev = [];
    for (let k = 0; k < ruta.length; k++) { const n = ruta[k], v = visitas[n - 1];
      let s = (k ? ini0[k - 1] + visitas[ruta[k - 1] - 1].serv : ini) + tt[k ? ruta[k - 1] : 0][n], sl = 0;
      const temprano = Math.max(v.ini, ini), limite = Math.max(v.ini, v.fin - v.serv);
      if (s < temprano) { let falta = temprano - s; const t0 = Math.min(falta, espera); sl = t0; s += t0; falta -= t0;
        let margen = Infinity;
        for (let j = k - 1; j >= 0 && falta > 0; j--) { margen = Math.min(margen, tarde[j] - ini0[j]);
          const toma = Math.min(falta, espera - slack[j], margen); if (toma <= 0) continue;
          for (let i = j; i < k; i++) ini0[i] += toma; slack[j] += toma; margen -= toma; falta -= toma; s += toma; }
        if (falta > 0) return null; }
      if (s > limite) return null; ini0.push(s); slack.push(sl); tarde.push(limite); }
    const t = ruta.length ? ini0[ruta.length - 1] + visitas[ruta[ruta.length - 1] - 1].serv + tt[ruta[ruta.length - 1]][0] : ini;
    return t > fin ? null : { fin: t, lleg: ini0 }; };
  const viaje = ruta => { let s = 0, p = 0; for (const n of ruta) { s += tt[p][n]; p = n; } return s + tt[p][0]; };
  const costo = rutas => { let s = 0, mx = ini; for (const r of rutas) { s += viaje(r); const x = sim(r); if (x && r.length) mx = Math.max(mx, x.fin); } return s + coef * (mx - ini); };
  const pen = n => { const v = visitas[n - 1]; return v.obligatoria ? o.penalidad_obligatoria_min : o.penalidad_base_min + v.prioridad * o.penalidad_por_punto_min; };
  const total = (rs, om) => costo(rs) + om.reduce((s, n) => s + pen(n), 0);

  // construcción por inserción más barata con un orden dado
  const construir = orden => { const rs = Array.from({ length: nv }, () => []), om = [];
    for (const n of orden) if (!insertarEn(rs, n, false)) om.push(n); return [rs, om]; };
  // conPenalidad=false: inserta si es factible (construcción). true: solo si conviene frente a la penalidad.
  const insertarEn = (rs, n, conPenalidad = true) => { let mejor = null; const c0 = costo(rs);
    rs.forEach((r, k) => { for (let p = 0; p <= r.length; p++) { const nr = [...r.slice(0, p), n, ...r.slice(p)]; if (!sim(nr)) continue;
      const tmp = rs.map((x, j) => j === k ? nr : x), dc = costo(tmp) - c0; if (!mejor || dc < mejor[0]) mejor = [dc, k, nr]; } });
    // como OR-Tools: se inserta solo si el costo extra (viaje + balance) es menor que la penalidad por omitirla
    if (mejor && (!conPenalidad || mejor[0] < pen(n))) { rs[mejor[1]] = mejor[2]; return true; } return false; };

  // búsqueda local con primera mejora: 2-opt, reubicación de cadenas (1–3 visitas), intercambio y reinserción
  const mejorar = (rs, om) => {
    const prueba = tmp => tmp.every(sim) && costo(tmp) < costo(rs) - 1e-9;
    for (let it = 0; it < 200; it++) {
      let cambio = false;
      for (let k = 0; k < nv && !cambio; k++) { const r = rs[k];
        for (let i = 0; i < r.length - 1 && !cambio; i++) for (let j = i + 1; j < r.length && !cambio; j++) {
          const tmp = rs.map((x, q) => q === k ? [...r.slice(0, i), ...r.slice(i, j + 1).reverse(), ...r.slice(j + 1)] : x);
          if (prueba(tmp)) { rs.splice(0, nv, ...tmp); cambio = true; } } }
      for (let L = 1; L <= 3 && !cambio; L++) for (let a = 0; a < nv && !cambio; a++) for (let i = 0; i + L <= rs[a].length && !cambio; i++) {
        const cad = rs[a].slice(i, i + L), ra = [...rs[a].slice(0, i), ...rs[a].slice(i + L)];
        for (let b = 0; b < nv && !cambio; b++) { const dest = a === b ? ra : rs[b];
          for (let p = 0; p <= dest.length && !cambio; p++) { if (a === b && p === i) continue;
            for (const c of L > 1 ? [cad, [...cad].reverse()] : [cad]) { const rb = [...dest.slice(0, p), ...c, ...dest.slice(p)];
              const tmp = rs.map((x, q) => q === b ? rb : q === a ? ra : x); if (prueba(tmp)) { rs.splice(0, nv, ...tmp); cambio = true; break; } } } } }
      for (let a = 0; a < nv && !cambio; a++) for (let b = a + 1; b < nv && !cambio; b++) for (let i = 0; i < rs[a].length && !cambio; i++) for (let j = 0; j < rs[b].length && !cambio; j++) {
        const ra = [...rs[a]], rb = [...rs[b]]; [ra[i], rb[j]] = [rb[j], ra[i]];
        const tmp = rs.map((x, q) => q === a ? ra : q === b ? rb : x); if (prueba(tmp)) { rs.splice(0, nv, ...tmp); cambio = true; } }
      if (!cambio) for (let i = om.length - 1; i >= 0; i--) if (insertarEn(rs, om[i])) { om.splice(i, 1); cambio = true; }
      // retiro: omitir una visita si quitarla ahorra más que su penalidad
      for (let a = 0; a < nv && !cambio; a++) for (let i = 0; i < rs[a].length && !cambio; i++) {
        const n = rs[a][i], tmp = rs.map((x, q) => q === a ? x.filter((_, j) => j !== i) : x);
        if (sim(tmp[a]) && costo(rs) - costo(tmp) > pen(n) + 1e-9) { rs.splice(0, nv, ...tmp); om.push(n); cambio = true; } }
      if (!cambio) break;
    }
    return [rs, om];
  };

  // arranque múltiple: varios órdenes de inserción; gana el menor costo total (viaje + balance + penalidades)
  const ids = visitas.map((v, i) => i + 1), V = n => visitas[n - 1];
  const ang = n => Math.atan2(V(n).lat - cfg.deposito.lat, V(n).lon - cfg.deposito.lon);
  let semilla = 7; const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  const ordenes = [
    [...ids].sort((a, b) => (V(b).obligatoria - V(a).obligatoria) || (V(b).prioridad - V(a).prioridad)),
    [...ids].sort((a, b) => (V(a).fin - V(b).fin) || (V(b).prioridad - V(a).prioridad)),
    [...ids].sort((a, b) => km[0][b] - km[0][a]),
    [...ids].sort((a, b) => ang(a) - ang(b)),
    [...ids].sort(() => azar() - .5),
  ];
  let mejor = null;
  for (const ord of ordenes) { const [rs, om] = mejorar(...construir(ord)); const val = total(rs, om); if (!mejor || val < mejor[0]) mejor = [val, rs.map(r => [...r]), [...om]]; }
  const rutas = mejor[1], omit = mejor[2];
  // salida en el mismo formato que plan_dias.json
  const res = { rutas: [], omitidas: omit.map(n => visitas[n - 1]).map(v => ({ id: v.id, lat: v.lat, lon: v.lon, prioridad: v.prioridad })), km: 0 };
  const servidos = new Set();
  rutas.forEach((r, k) => { const s = sim(r) || { fin: ini, lleg: [] }; let kmr = 0, p = 0;
    const paradas = r.map((n, q) => { kmr += km[p][n]; p = n; servidos.add(n); const v = visitas[n - 1];
      return { id: v.id, lat: v.lat, lon: v.lon, llegada: toHora(s.lleg[q]), salida: toHora(s.lleg[q] + v.serv), prioridad: v.prioridad, ventana: v.ventana }; });
    kmr += km[p][0]; res.km += kmr; res.rutas.push({ vendedor: k + 1, km: r2(kmr), regreso: toHora(s.fin), paradas }); });
  res.km = r2(res.km);
  // referencia: vecino más cercano con las mismas visitas atendidas
  const pend = new Set(servidos), rec = []; let act = 0;
  while (pend.size) { let b = null; for (const n of pend) if (b === null || km[act][n] < km[act][b]) b = n; rec.push(b); pend.delete(b); act = b; }
  const tam = Math.ceil(rec.length / nv) || 1; let kmNN = 0;
  for (let i = 0; i < rec.length; i += tam) { let p = 0; for (const n of rec.slice(i, i + tam)) { kmNN += km[p][n]; p = n; } kmNN += km[p][0]; }
  res.km_vecino = r2(kmNN); res.estado = "HEURISTICA_NAVEGADOR";
  return res;
}

/* ---------------- recálculo completo ---------------- */
let R = null;
function recalcular() {
  const t0 = performance.now();
  const dec = evaluar(), zonas = zonificar(dec), dias = asignarDias(dec, zonas);
  const nd = cfg.horizonte.dias.length * cfg.horizonte.semanas, planWeb = [];
  for (let d = 0; d < nd; d++) {
    const vis = clientes.filter(c => (dias[c.id] || []).includes(d)).map(c => ({ id: c.id, lat: c.lat, lon: c.lon, ini: c.ini, fin: c.fin, serv: servicio(c), prioridad: dec[c.id].puntaje, obligatoria: dec[c.id].obligatoria, ventana: `${c.ventana_inicio}–${c.ventana_fin}` }));
    planWeb.push({ dia: nombreDia(d), ...resolverDia(vis) });
  }
  const esBase = mismaBase(), escOr = esBase ? D.escenarios[String(cfg.flota.vendedores_por_dia)] : null;
  if (!escOr && estado.motor === "ortools") estado.motor = "web";
  R = { dec, zonas, dias, planWeb, escOr, ms: performance.now() - t0 };
  pintarTodo();
}
function mismaBase() { // ¿los parámetros coinciden con la configuración base (salvo el número de vendedores)?
  const a = JSON.parse(JSON.stringify(cfg)), b = JSON.parse(JSON.stringify(BASE));
  a.flota.vendedores_por_dia = b.flota.vendedores_por_dia = 0; return JSON.stringify(a) === JSON.stringify(b);
}
const planActivo = () => estado.motor === "ortools" && R.escOr ? R.escOr.dias : R.planWeb;

/* ---------------- interfaz ---------------- */
function armarControles() {
  const bind = (id, get, set, show) => { const el = $("#" + id); el.value = get(); $("#o" + id.slice(1)).textContent = show(get());
    el.oninput = () => { set(Number(el.value)); $("#o" + id.slice(1)).textContent = show(Number(el.value)); programar(); }; return el; };
  const ctrls = [
    () => bind("pVend", () => cfg.flota.vendedores_por_dia, v => cfg.flota.vendedores_por_dia = v, v => v),
    () => bind("pFin", () => toMin(cfg.flota.fin_jornada) / 60, v => cfg.flota.fin_jornada = String(v).padStart(2, "0") + ":00", v => String(v).padStart(2, "0") + ":00"),
    () => bind("pVel", () => cfg.flota.velocidad_kmh, v => cfg.flota.velocidad_kmh = v, v => v + " km/h"),
    () => bind("pRF1", () => regla("RF1").si.valor, v => regla("RF1").si.valor = v, v => v + " días"),
    () => bind("pRF4", () => Math.round(regla("RF4").si.valor * 100), v => regla("RF4").si.valor = v / 100, v => v + " %"),
    () => bind("pSegA", () => seg("A").ventas_min, v => seg("A").ventas_min = v, v => "S/ " + fmt(v)),
    () => bind("pSegB", () => seg("B").ventas_min, v => seg("B").ventas_min = v, v => "S/ " + fmt(v)),
  ];
  ctrls.forEach(f => f());
  [["pRF2", "RF2"], ["pRF3", "RF3"], ["pRP1", "RP1"]].forEach(([id, rid]) => { const el = $("#" + id); el.checked = regla(rid).activa !== false;
    el.onchange = () => { regla(rid).activa = el.checked; if (el.checked) delete regla(rid).activa; programar(); }; });
  // pesos
  const cont = $("#pesos"); cont.innerHTML = Object.keys(cfg.prioridad.pesos).map(k => `<div class="f"><label for="w_${k}"><span><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${PESO_COLOR[k]};margin-right:6px"></i>${PESO_NOMBRE[k]}</span><output id="ow_${k}"></output></label><input type="range" id="w_${k}" min="0" max="0.6" step="0.05"></div>`).join("") + `<div><div class="wbar" id="wbar"></div><p class="hint" style="margin-top:6px">Los pesos se normalizan: lo que cuenta es su proporción.</p></div>`;
  Object.keys(cfg.prioridad.pesos).forEach(k => { const el = $("#w_" + k); el.value = cfg.prioridad.pesos[k];
    el.oninput = () => { cfg.prioridad.pesos[k] = Number(el.value); pintarPesos(); programar(); }; });
  pintarPesos();
  segmentado("#pFuente", () => cfg.segmentacion.campo_ventas, v => { cfg.segmentacion.campo_ventas = v; programar(); });
  segmentado("#motor", () => estado.motor, v => { if (v === "ortools" && !R.escOr) { toast("OR-Tools está precalculado solo para los parámetros base con 1, 2 o 3 vendedores"); return; } estado.motor = v; pintarTodo(); });
  $("#btnReset").onclick = () => { cfg = JSON.parse(JSON.stringify(BASE)); estado.motor = "ortools"; armarControles(); recalcular(); toast("Parámetros restablecidos"); };
  $("#btnOrtools").onclick = () => { if (!mismaBase()) { cfg = JSON.parse(JSON.stringify({ ...BASE, flota: { ...BASE.flota, vendedores_por_dia: Math.min(3, cfg.flota.vendedores_por_dia) } })); armarControles(); }
    estado.motor = "ortools"; recalcular(); toast("Solución OR-Tools (Python) para " + cfg.flota.vendedores_por_dia + " vendedor(es)"); };
  $$(".tab").forEach(b => b.onclick = () => irA(b.dataset.tab));
  $$(".step").forEach(b => b.onclick = () => { irA(b.dataset.go); $(".layout").scrollIntoView({ behavior: "smooth" }); });
  $("#btnAyuda").onclick = () => $("#dlgAyuda").showModal(); $("#btnCerrar").onclick = () => $("#dlgAyuda").close();
  $("#btnTema").onclick = () => { const h = document.documentElement, oscuro = h.dataset.theme ? h.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    h.dataset.theme = oscuro ? "light" : "dark"; try { localStorage.setItem("tema", h.dataset.theme); } catch (e) {} pintarTodo(); };
  $("#qPri").oninput = pintarPrioridad; $("#qAud").oninput = pintarAuditoria; $("#btnCsv").onclick = descargarCsv;
}
try { const t = localStorage.getItem("tema"); if (t) document.documentElement.dataset.theme = t; } catch (e) {}
const regla = id => cfg.reglas_frecuencia.concat(cfg.reglas_prioridad).find(r => r.id === id);
const seg = n => cfg.segmentos.find(s => s.nombre === n);
function segmentado(sel, get, set) { const el = $(sel); const pint = () => $$("button", el).forEach(b => b.classList.toggle("on", b.dataset.v === get()));
  $$("button", el).forEach(b => b.onclick = () => { set(b.dataset.v); pint(); }); pint(); el._pint = pint; }
function pintarPesos() { const p = cfg.prioridad.pesos, t = Object.values(p).reduce((a, b) => a + b, 0) || 1;
  for (const k in p) $("#ow_" + k).textContent = Math.round(100 * p[k] / t) + " %";
  $("#wbar").innerHTML = Object.keys(p).map(k => `<span style="width:${100 * p[k] / t}%;background:${PESO_COLOR[k]}" title="${PESO_NOMBRE[k]}"></span>`).join(""); }
let tm; function programar() { $("#estadoParam").textContent = "Recalculando…"; $("#estadoParam").className = "pill";
  document.body.style.cursor = "progress"; $("#kpis").style.opacity = .55;
  // setTimeout (no requestAnimationFrame): así también recalcula si la pestaña está en segundo plano
  clearTimeout(tm); tm = setTimeout(() => { recalcular(); document.body.style.cursor = ""; $("#kpis").style.opacity = 1; }, 250); }
function irA(tab) { $$(".tab").forEach(b => b.classList.toggle("on", b.dataset.tab === tab)); $$(".view").forEach(v => v.classList.toggle("on", v.id === "v-" + tab));
  $$(".step").forEach(s => s.classList.toggle("on", s.dataset.go === tab)); if (tab === "rutas") setTimeout(() => mapa.invalidateSize(), 50); }
let tt; function toast(m) { const t = $("#toast"); t.textContent = m; t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 2400); }

function pintarTodo() {
  const base = mismaBase();
  $("#estadoParam").textContent = base ? "Escenario base" : "Modificado"; $("#estadoParam").className = base ? "pill g" : "pill w";
  $("#motor")._pint && $("#motor")._pint(); $("#pFuente")._pint && $("#pFuente")._pint();
  pintarKpis(); pintarDias(); pintarRuta(); pintarPrioridad(); pintarAuditoria(); pintarCliente();
}

function totales(plan) { let prog = 0, at = 0, km = 0, nn = 0, oblOm = 0;
  plan.forEach(d => { const a = d.rutas.reduce((s, r) => s + r.paradas.length, 0); at += a; prog += a + d.omitidas.length; km += d.km; nn += d.km_vecino;
    d.omitidas.forEach(o => { if (R.dec[o.id] && R.dec[o.id].obligatoria) oblOm++; }); });
  return { prog, at, km, nn, oblOm }; }

function pintarKpis() {
  const plan = planActivo(), t = totales(plan), p = D.escenarios["2"].resumen.pronostico;
  const susp = Object.values(R.dec).filter(d => d.suspendido).length, obl = Object.values(R.dec).filter(d => d.obligatoria).length;
  const ahorro = t.nn ? 100 * (t.nn - t.km) / t.nn : 0;
  const k = [
    [fmt(t.at) + " / " + fmt(t.prog), "visitas atendidas en 2 semanas", t.prog ? `<small class="${t.at === t.prog ? "up" : "down"}">${fmt(100 * t.at / t.prog, 1)} % de cumplimiento</small>` : ""],
    [fmt(t.km, 0) + " km", "recorrido total", `<small class="mut">${estado.motor === "ortools" && R.escOr ? "OR-Tools (Python)" : "heurística en el navegador"}</small>`],
    [fmt(ahorro, 1) + " %", "menos km que vecino más cercano", `<small class="${ahorro >= 0 ? "up" : "down"}">mismas visitas atendidas</small>`],
    [fmt(100 * p.wape_cartera, 1) + " %", "error del pronóstico (WAPE)", `<small class="up">${fmt(p.mejora_vs_ingenuo_pct, 1)} % mejor que repetir la última semana</small>`],
    [obl - t.oblOm + " / " + obl, "visitas obligatorias cubiertas", `<small class="mut">${susp} cliente(s) suspendido(s) por regla</small>`],
    [fmt(R.ms, 0) + " ms", "recálculo en el navegador", `<small class="mut">78 clientes · 12 días</small>`],
  ];
  $("#kpis").innerHTML = k.map(([a, b, c]) => `<div class="kpi"><b>${a}</b><span>${b}</span>${c}</div>`).join("");
}

function pintarDias() {
  const plan = planActivo();
  $("#dias").innerHTML = plan.map((d, i) => `<button class="chip ${i === estado.dia ? "on" : ""}" role="tab" aria-selected="${i === estado.dia}" data-i="${i}">${esc(d.dia)}${d.omitidas.length ? '<span class="dot" title="Hay visitas no atendidas"></span>' : ""}</button>`).join("");
  $$("#dias .chip").forEach(b => b.onclick = () => { estado.dia = Number(b.dataset.i); pintarDias(); pintarRuta(); });
  const or = estado.motor === "ortools" && R.escOr;
  $("#aviso").className = "notice" + (or ? "" : " w");
  $("#aviso").innerHTML = or
    ? `<b>Solución OR-Tools.</b>&nbsp;Calculada en Python con Google OR-Tools (búsqueda local guiada, 3 s por día) para los parámetros base y ${cfg.flota.vendedores_por_dia} vendedor(es). Cambia cualquier parámetro para explorar en vivo.`
    : `<b>Heurística en el navegador.</b>&nbsp;Inserción más barata + 2-opt + reubicación, recalculada al instante con tus parámetros. ${R.escOr ? "Cambia a «OR-Tools» para ver la solución exacta del escenario base." : "Para estos parámetros no hay solución OR-Tools precalculada; usa «Restablecer» o «Ver OR-Tools»."}`;
}

function iniciarMapa() {
  mapa = L.map("map", { zoomControl: true, scrollWheelZoom: false }).setView([cfg_dep().lat, cfg_dep().lon], 11);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(mapa);
  capa = L.layerGroup().addTo(mapa);
}
const cfg_dep = () => (cfg || D.config).deposito;

function pintarRuta() {
  const plan = planActivo(); if (estado.dia >= plan.length) estado.dia = 0;
  const d = plan[estado.dia], col = VHEX(); capa.clearLayers();
  const dep = [cfg.deposito.lat, cfg.deposito.lon], bounds = [dep];
  d.rutas.forEach((r, k) => { if (!r.paradas.length) return; const c = col[k % col.length];
    const linea = [dep, ...r.paradas.map(p => [p.lat, p.lon]), dep];
    L.polyline(linea, { color: c, weight: 3, opacity: .85 }).addTo(capa);
    r.paradas.forEach((p, n) => { bounds.push([p.lat, p.lon]);
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: `<div class="num-icon" style="background:${c};width:22px;height:22px">${n + 1}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }) })
        .bindTooltip(`<b>${esc(p.id)}</b> · vendedor ${r.vendedor}<br>Llega ${p.llegada} · sale ${p.salida}<br>Ventana ${esc(p.ventana)} · prioridad ${p.prioridad}`).addTo(capa); }); });
  d.omitidas.forEach(o => { bounds.push([o.lat, o.lon]); L.circleMarker([o.lat, o.lon], { radius: 9, color: "#d97706", weight: 2.5, dashArray: "4 3", fill: false })
    .bindTooltip(`<b>${esc(o.id)}</b> no atendida · prioridad ${o.prioridad}`).addTo(capa); });
  L.marker(dep, { icon: L.divIcon({ className: "", html: '<div class="dep-icon"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }).bindTooltip(esc(cfg.deposito.nombre)).addTo(capa);
  if (bounds.length > 1) mapa.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
  $("#leyenda").innerHTML = d.rutas.map((r, k) => `<span><i style="background:${col[k % col.length]}"></i>Vendedor ${r.vendedor}</span>`).join("") + '<span><i style="border:2px dashed #d97706;background:none"></i>No atendida</span><span><i style="background:#0f1b2d"></i>Almacén</span><span>Líneas rectas entre paradas</span>';
  // comparación de km
  const web = R.planWeb[estado.dia], or = R.escOr ? R.escOr.dias[estado.dia] : null;
  const filas = [["Vecino más cercano", d.km_vecino, "var(--mut)"], ["Navegador (heurística)", web.km, "var(--acc)"]];
  if (or) filas.push(["OR-Tools (Python)", or.km, "var(--pri)"]);
  const mx = Math.max(...filas.map(f => f[1])) || 1;
  $("#tDia").textContent = `${d.dia} · km del día`;
  $("#cmp").innerHTML = filas.map(([n, v, c]) => `<div class="row"><span>${n}</span><div class="track"><div class="fill" style="width:${100 * v / mx}%;background:${c}"></div></div><span class="val">${fmt(v, 1)}</span></div>`).join("") +
    (or ? "" : `<p class="hint">OR-Tools no disponible para estos parámetros.</p>`);
  // agenda tipo Gantt
  const ini = toMin(cfg.flota.inicio_jornada), fin = toMin(cfg.flota.fin_jornada), span = fin - ini;
  const horas = []; for (let h = ini; h <= fin; h += 60) horas.push(toHora(h));
  $("#axis").innerHTML = horas.map(h => `<span>${h.slice(0, 2)}h</span>`).join("");
  $("#gantt").innerHTML = d.rutas.map((r, k) => { let prev = ini;
    const seg = r.paradas.map(p => { const a = toMin(p.llegada), b = toMin(p.salida), viaje = `<div class="t" style="left:${100 * (prev - ini) / span}%;width:${100 * Math.max(0, a - prev) / span}%;background:${col[k % col.length]}"></div>`; prev = b;
      return viaje + `<div class="s" style="left:${100 * (a - ini) / span}%;width:${Math.max(.6, 100 * (b - a) / span)}%;background:${col[k % col.length]}" title="${esc(p.id)} ${p.llegada}–${p.salida}"></div>`; }).join("");
    return `<div class="lane"><span>Vendedor ${r.vendedor}<br><small class="mut">${r.paradas.length} visitas · ${fmt(r.km, 1)} km</small></span><div class="track">${seg}</div></div>`; }).join("");
  $("#omit").innerHTML = d.omitidas.length ? d.omitidas.map(o => `<span class="pill w" style="margin:2px">${esc(o.id)} · prioridad ${o.prioridad}</span>`).join("") + `<p class="hint" style="margin-top:6px">No caben en la jornada: no atenderlas cuesta menos que incluirlas, y la penalidad crece con la prioridad.</p>` : `<span class="pill g">Todas las visitas del día caben en la jornada</span>`;
  $("#tParadas").innerHTML = `<thead><tr><th>Vendedor</th><th>#</th><th>Cliente</th><th>Llega</th><th>Sale</th><th>Ventana</th><th>Prioridad</th></tr></thead><tbody>` +
    d.rutas.flatMap(r => r.paradas.map((p, n) => `<tr><td><i style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${col[(r.vendedor - 1) % col.length]};margin-right:6px"></i>${r.vendedor}</td><td>${n + 1}</td><td>${esc(p.id)}</td><td>${p.llegada}</td><td>${p.salida}</td><td>${esc(p.ventana)}</td><td>${p.prioridad}</td></tr>`)).join("") + "</tbody>";
}

/* ---------------- pronóstico ---------------- */
function armarPronostico() {
  const sel = $("#selCliente");
  sel.innerHTML = clientes.map(c => `<option value="${c.id}">${c.id} · ${esc(c.localidad)} · ${esc(D.series[c.id].modelo.replaceAll("_", " "))}</option>`).join("");
  estado.cliente = (clientes.find(c => D.series[c.id].modelo === "holt_winters") || clientes[0]).id; sel.value = estado.cliente;
  sel.onchange = () => { estado.cliente = sel.value; pintarCliente(); };
  const mix = D.escenarios["2"].resumen.pronostico.modelos_elegidos, tot = Object.values(mix).reduce((a, b) => a + b, 0);
  $("#mixModelos").innerHTML = Object.entries(mix).sort((a, b) => b[1] - a[1]).map(([m, n]) => `<div class="row"><span>${esc(m.replaceAll("_", " "))}</span><div class="track"><div class="fill" style="width:${100 * n / tot}%;background:var(--pri)"></div></div><span class="val">${n}</span></div>`).join("");
}
function pintarCliente() {
  if (!estado.cliente) return; const s = D.series[estado.cliente], c = clientes.find(x => x.id === estado.cliente), d = R.dec[c.id];
  const h = s.historia, n = h.length, pr = s.pred_prueba, fut = s.pronostico, W = 900, H = 300, P = { l: 52, r: 16, t: 14, b: 28 };
  const todos = [...h, ...pr, ...fut], mx = Math.max(...todos) * 1.08, mn = Math.min(0, ...todos), N = n + fut.length;
  const X = i => P.l + (W - P.l - P.r) * i / (N - 1), Y = v => P.t + (H - P.t - P.b) * (1 - (v - mn) / (mx - mn));
  const linea = (pts, c, w, dash = "") => `<polyline fill="none" stroke="${c}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ""} stroke-linejoin="round" points="${pts.map(([i, v]) => X(i).toFixed(1) + "," + Y(v).toFixed(1)).join(" ")}"/>`;
  let g = "";
  for (let k = 0; k <= 4; k++) { const v = mn + (mx - mn) * k / 4; g += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${P.l - 6}" y="${Y(v) + 3}" text-anchor="end">${fmt(v)}</text>`; }
  if (pr.length) g += `<rect x="${X(n - pr.length)}" y="${P.t}" width="${X(n - 1) - X(n - pr.length)}" height="${H - P.t - P.b}" fill="var(--acc)" opacity=".07"/><text x="${X(n - pr.length) + 4}" y="${P.t + 12}" text-anchor="start">semanas de prueba</text>`;
  g += `<rect x="${X(n - 1)}" y="${P.t}" width="${X(N - 1) - X(n - 1)}" height="${H - P.t - P.b}" fill="var(--ok)" opacity=".08"/>`;
  g += linea(h.map((v, i) => [i, v]), "var(--pri)", 2);
  if (pr.length) g += linea(pr.map((v, i) => [n - pr.length + i, v]), "var(--acc)", 2.2, "5 4");
  g += linea([[n - 1, h[n - 1]], ...fut.map((v, i) => [n + i, v])], "var(--ok)", 3);
  fut.forEach((v, i) => g += `<circle cx="${X(n + i)}" cy="${Y(v)}" r="4" fill="var(--ok)"><title>Semana +${i + 1}: S/ ${fmt(v)}</title></circle>`);
  g += `<text x="${P.l}" y="${H - 8}" text-anchor="start">hace 52 semanas</text><text x="${X(n - 1)}" y="${H - 8}" text-anchor="middle">hoy</text><text x="${W - P.r}" y="${H - 8}" text-anchor="end">+${fut.length} sem</text>`;
  $("#chart").innerHTML = g;
  const w = s.real_prueba.length ? (100 * s.real_prueba.reduce((a, v, i) => a + Math.abs(v - s.pred_prueba[i]), 0) / s.real_prueba.reduce((a, v) => a + v, 0)) : null;
  const filas = [["Modelo elegido", esc(s.modelo.replaceAll("_", " ")) + (Object.keys(s.parametros).length ? ` <span class="mut">(${Object.entries(s.parametros).map(([k, v]) => k + " " + v).join(", ")})</span>` : "")],
    ["Error en prueba (WAPE)", w === null ? "sin validación (historia corta)" : fmt(w, 1) + " %"],
    ["Venta mensual histórica", "S/ " + fmt(c.ventas_mensuales)], ["Venta mensual pronosticada", "S/ " + fmt(c.ventas_mensuales_pronosticadas)],
    ["Crecimiento pronosticado", `<span class="${c.crecimiento_pronosticado >= 0 ? "up" : "down"}">${fmt(100 * c.crecimiento_pronosticado, 1)} %</span>`],
    ["Segmento y frecuencia", `${d.segmento} · ${d.frecuencia} visita(s)/semana`], ["Reglas aplicadas", d.reglasF.length ? d.reglasF.map(r => `<span class="pill" style="margin:1px">${esc(r.split(":")[0])}</span>`).join(" ") : "ninguna"]];
  $("#detCliente").innerHTML = `<table><tbody>${filas.map(([a, b]) => `<tr><td class="mut">${a}</td><td><b>${b}</b></td></tr>`).join("")}</tbody></table>`;
}

/* ---------------- prioridad y auditoría ---------------- */
function filasAuditoria() {
  const plan = planActivo(), at = {}, om = {};
  plan.forEach(d => { d.rutas.forEach(r => r.paradas.forEach(p => (at[p.id] = at[p.id] || []).push(d.dia))); d.omitidas.forEach(o => (om[o.id] = om[o.id] || []).push(d.dia)); });
  return clientes.map(c => { const d = R.dec[c.id]; return { c, d, zona: c.id in R.zonas ? R.zonas[c.id] + 1 : "—", dias: (R.dias[c.id] || []).map(nombreDia), at: at[c.id] || [], om: om[c.id] || [],
    decision: d.suspendido ? "Suspendido por regla" : (om[c.id] ? "Atención parcial: sin cupo" : "Atendido según frecuencia") }; });
}
function pintarPrioridad() {
  const q = $("#qPri").value.toLowerCase(), pesos = Object.keys(cfg.prioridad.pesos);
  $("#legPesos").innerHTML = pesos.map(k => `<span><i style="background:${PESO_COLOR[k]}"></i>${PESO_NOMBRE[k]}</span>`).join("");
  const filas = filasAuditoria().filter(f => !q || (f.c.id + " " + f.c.localidad).toLowerCase().includes(q)).sort((a, b) => b.d.puntaje - a.d.puntaje);
  $("#tPri").innerHTML = `<thead><tr><th>#</th><th>Cliente</th><th>Localidad</th><th>Prioridad</th><th>Composición del puntaje</th><th>Segmento</th><th>Frecuencia</th><th>Reglas</th></tr></thead><tbody>` +
    filas.map((f, i) => `<tr><td>${i + 1}</td><td><b>${esc(f.c.id)}</b></td><td>${esc(f.c.localidad)}</td><td><b>${fmt(f.d.puntaje, 1)}</b>${f.d.obligatoria ? ' <span class="pill w">obligatoria</span>' : ""}</td>
      <td><div class="stack" title="${pesos.map(k => PESO_NOMBRE[k] + ": " + f.d.comp[k]).join(" · ")}">${pesos.map(k => `<span style="width:${f.d.comp[k]}%;background:${PESO_COLOR[k]}"></span>`).join("")}</div></td>
      <td>${f.d.segmento}</td><td>${f.d.base === f.d.frecuencia ? f.d.frecuencia : `${f.d.base} → <b>${f.d.frecuencia}</b>`}/sem</td>
      <td>${f.d.reglasF.concat(f.d.reglasP).map(r => `<span class="pill${r.startsWith("RF3") ? " w" : ""}" title="${esc(r)}" style="margin:1px">${esc(r.split(/[ :]/)[0])}</span>`).join("") || '<span class="mut">—</span>'}</td></tr>`).join("") + "</tbody>";
}
function pintarAuditoria() {
  const q = $("#qAud").value.toLowerCase();
  const filas = filasAuditoria().filter(f => !q || JSON.stringify([f.c.id, f.c.localidad, f.d.reglasF, f.d.reglasP, f.decision]).toLowerCase().includes(q));
  $("#tAud").innerHTML = `<thead><tr><th>Cliente</th><th>Venta pronosticada</th><th>Frecuencia</th><th>Reglas de frecuencia</th><th>Prioridad</th><th>Zona</th><th>Días programados</th><th>Atendidas</th><th>No atendidas</th><th>Decisión</th></tr></thead><tbody>` +
    filas.map(f => `<tr><td><b>${esc(f.c.id)}</b><br><small class="mut">${esc(f.c.localidad)}</small></td><td>S/ ${fmt(f.c.ventas_mensuales_pronosticadas)}</td><td>${f.d.base} → ${f.d.frecuencia}</td>
      <td style="max-width:280px">${f.d.reglasF.map(esc).join("<br>") || "—"}</td><td>${fmt(f.d.puntaje, 1)}</td><td>${f.zona}</td><td style="max-width:220px">${f.dias.join(", ") || "—"}</td><td>${f.at.length}</td><td>${f.om.join(", ") || "—"}</td>
      <td><span class="pill ${f.decision.startsWith("Atendido") ? "g" : "w"}">${f.decision}</span></td></tr>`).join("") + "</tbody>";
}
function descargarCsv() {
  const filas = filasAuditoria(), pesos = Object.keys(cfg.prioridad.pesos);
  const cab = ["id", "localidad", "venta_pronosticada", "crecimiento_pct", "segmento", "frecuencia_base", "frecuencia_final", "reglas_frecuencia", "prioridad", ...pesos.map(k => "aporte_" + k), "reglas_prioridad", "obligatoria", "zona", "dias_programados", "visitas_atendidas", "no_atendidas", "decision"];
  const q = v => `"${String(v).replaceAll('"', '""')}"`;
  const lin = filas.map(f => [f.c.id, f.c.localidad, f.c.ventas_mensuales_pronosticadas, r2(100 * f.c.crecimiento_pronosticado), f.d.segmento, f.d.base, f.d.frecuencia, f.d.reglasF.join(" | "), f.d.puntaje, ...pesos.map(k => f.d.comp[k]), f.d.reglasP.join(" | "), f.d.obligatoria, f.zona, f.dias.join(", "), f.at.length, f.om.join(", "), f.decision].map(q).join(";"));
  const blob = new Blob(["﻿" + cab.join(";") + "\n" + lin.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "optirutas_auditoria.csv"; a.click(); URL.revokeObjectURL(a.href); toast("CSV descargado");
}
