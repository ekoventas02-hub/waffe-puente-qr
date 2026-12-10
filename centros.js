// centros.js — Centros de costo del panel web para el puente WAFFE.
//
// El puente NO hardcodea la lista de centros: al arrancar la pide al
// panel (GET <APP_URL>/api/bridge.php?action=centros, con la misma
// BRIDGE_KEY del envío de registros) y la guarda en caché en
// data/centros.json. La refresca cada hora y también cuando una
// resolución falla (por si el panel tiene un centro nuevo). Si el panel
// no responde, usa la última caché; si no hay caché, usa la lista
// embebida (CENTROS_RESPALDO) SOLO como último respaldo — esa lista es
// un espejo de cost_centers de la app, no la fuente principal. Un
// centro nuevo que Uriel cree en el panel se reconoce solo en el
// próximo refresco, sin tocar código.
//
// La resolución ("caja ..." -> código) es la misma de la v7.1: se quita
// el "CAJA" inicial (y "DE"/"DEL"/artículo si sigue), se normaliza
// (minúsculas, sin tildes) y se busca coincidencia con un código:
// exacta, luego que el código empiece por lo que queda, luego que lo
// contenga. Ejemplos: "caja planta garzón" -> PLANTA GARZON;
// "caja concretos" -> CONCRETOS PYS; "caja waffe" -> WAFFE.

const store = require('./store');
const sync = require('./sync');

const ARCHIVO_CACHE = 'centros.json';
const INTERVALO_MS = 60 * 60 * 1000; // 1 hora
const TIEMPO_MINIMO_ENTRE_INTENTOS_MS = 60 * 1000; // 1 minuto
const TIMEOUT_MS = 10000;

// Lista embebida SOLO como último respaldo (si el panel no responde y
// no hay caché). Espejo de cost_centers de la app a 2026-12-09; la
// fuente principal es siempre el panel.
const CENTROS_RESPALDO = [
  { code: 'ACABADOS', nombre: 'Acabados' },
  { code: 'ALQUILERES', nombre: 'Alquileres' },
  { code: 'ARENA', nombre: 'Arena' },
  { code: 'BARRANCA', nombre: 'Barranca' },
  { code: 'BORDILLOS', nombre: 'Bordillos' },
  { code: 'CONCRETOS PYS', nombre: 'Concretos PYS' },
  { code: 'CORIMA', nombre: 'Corima' },
  { code: 'EQUIPO', nombre: 'Equipo' },
  { code: 'FINCA', nombre: 'Finca' },
  { code: 'LOGISTICA', nombre: 'Logística' },
  { code: 'PLANTA GARZON', nombre: 'Planta Garzón' },
  { code: 'PYS ING', nombre: 'PYS ING' },
  { code: 'RECEBO', nombre: 'Recebo' },
  { code: 'TORREGRUA 1', nombre: 'Torregrúa 1' },
  { code: 'TORREGRUA 2', nombre: 'Torregrúa 2' },
  { code: 'TRITURADO', nombre: 'Triturado' },
  { code: 'UGR', nombre: 'UGR' },
  { code: 'URB-AEROP', nombre: 'Urbanismo / Aeropuerto' },
  { code: 'VOLQUETA', nombre: 'Volqueta' },
  { code: 'WAFFE', nombre: 'Waffe' },
  { code: 'PAJARITA', nombre: 'Pajarita' },
  { code: 'JADF', nombre: 'JADF' },
  { code: 'G-AEROP', nombre: 'Desmantelamiento aeropuerto' },
];

let listaPanel = null; // última lista buena (del panel o de la caché)
let origenLista = 'respaldo'; // 'panel' | 'cache' | 'respaldo'
let ultimoIntento = 0; // ms epoch del último intento de refresco
let refrescoEnCurso = null;
let intervalo = null;

// Normalizar para comparar: minúsculas, sin tildes, sin puntuación.
// (Copia local de cerebro.normalizar: este módulo no puede requerir
// cerebro, porque cerebro requiere este módulo.)
function normalizarCentro(texto) {
  return (texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function enTitulo(texto) {
  return String(texto || '').split(' ').filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

// Valida y normaliza una lista que venga del panel o de la caché:
// [{code, name}] o [{code, nombre}]. Sin código no hay centro.
function normalizarLista(lista) {
  if (!Array.isArray(lista)) return [];
  const out = [];
  for (const c of lista) {
    if (!c || typeof c !== 'object') continue;
    const code = String(c.code || c.codigo || '').trim().toUpperCase();
    const nombre = String(c.name || c.nombre || '').trim();
    if (code) out.push({ code, nombre: nombre || code });
  }
  return out;
}

// Lee la caché en disco (data/centros.json). Si es válida, queda como
// lista activa con origen 'cache'. No toca la red.
function cargarCache() {
  try {
    const cache = store.leer(ARCHIVO_CACHE, null);
    const lista = cache && normalizarLista(cache.centros);
    if (lista.length) {
      listaPanel = lista;
      origenLista = 'cache';
      return true;
    }
  } catch (e) {}
  return false;
}

// Pide la lista al panel. Guarda la caché en disco si viene bien.
// Nunca lanza: siempre resuelve {ok, ...}. Sin URL o clave configuradas
// no intenta nada (el puente funciona igual sin panel).
async function actualizarDesdePanel(fetchImpl) {
  const conf = sync.configApp();
  if (!conf.url || !conf.key) return { ok: false, error: 'sin configurar' };
  const hacerFetch = fetchImpl || fetch;
  const ctrl = new AbortController();
  const temporizador = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await hacerFetch(conf.url + '/api/bridge.php?action=centros', {
      method: 'GET',
      headers: { 'X-Bridge-Key': conf.key },
      signal: ctrl.signal,
    });
    const texto = await r.text();
    let datos = null;
    try { datos = JSON.parse(texto); } catch (e) {}
    if (r.status !== 200 || !datos || datos.ok !== true || !Array.isArray(datos.centros)) {
      return { ok: false, error: (datos && datos.error) || ('HTTP ' + r.status) };
    }
    const lista = normalizarLista(datos.centros);
    if (!lista.length) return { ok: false, error: 'lista vacía' };
    listaPanel = lista;
    origenLista = 'panel';
    try { store.guardar(ARCHIVO_CACHE, { actualizado: new Date().toISOString(), centros: lista }); } catch (e) {}
    return { ok: true, n: lista.length, origen: 'panel' };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'tiempo agotado' : ('sin red: ' + e.message) };
  } finally {
    clearTimeout(temporizador);
  }
}

// Lista activa: la del panel si la hay, si no la caché, si no el
// respaldo embebido. Nunca vacía.
function listaActiva() {
  if (listaPanel && listaPanel.length) return listaPanel;
  if (cargarCache()) return listaPanel;
  origenLista = 'respaldo';
  return CENTROS_RESPALDO;
}

// Refresco en segundo plano (no bloquea la respuesta al usuario):
// como mucho un intento por minuto, y uno solo en curso a la vez.
// Devuelve una promesa que nunca rechaza.
function refrescarEnSegundoPlano() {
  const ahora = Date.now();
  if (refrescoEnCurso) return refrescoEnCurso;
  if (ultimoIntento && ahora - ultimoIntento < TIEMPO_MINIMO_ENTRE_INTENTOS_MS && listaPanel) {
    return Promise.resolve({ ok: false, error: 'reciente' });
  }
  ultimoIntento = ahora;
  refrescoEnCurso = actualizarDesdePanel()
    .catch((e) => ({ ok: false, error: e.message }))
    .finally(() => { refrescoEnCurso = null; });
  return refrescoEnCurso;
}

// Arranque del servidor: caché primero, intento al panel, y refresco
// cada hora. Nunca lanza ni bloquea el arranque.
function inicializar() {
  cargarCache();
  refrescarEnSegundoPlano().catch(() => {});
  if (!intervalo) {
    intervalo = setInterval(() => { refrescarEnSegundoPlano().catch(() => {}); }, INTERVALO_MS);
    if (intervalo.unref) intervalo.unref();
  }
  return intervalo;
}

// Resuelve "caja ..." contra la lista activa. Devuelve el centro
// ({ code, nombre }) o null si no hay coincidencia.
function resolverCentro(frase) {
  const resto = normalizarCentro(frase || '')
    .replace(/^caja\s+/, '')
    .replace(/^(de|del)\s+/, '')
    .replace(/^(la|el|los|las|un|una)\s+/, '')
    .trim();
  if (!resto) return null;
  const lista = listaActiva();
  let c = lista.find((x) => normalizarCentro(x.code) === resto);
  if (c) return c;
  c = lista.find((x) => normalizarCentro(x.code).startsWith(resto));
  if (c) return c;
  c = lista.find((x) => normalizarCentro(x.code).includes(resto));
  return c || null;
}

// Nombre para mostrar de un centro guardado: si es un código conocido,
// su nombre canónico ("PLANTA GARZON" -> "Planta Garzón"); si no, el
// código en título ("CAJA BOGOTA" -> "Caja Bogota").
function nombreCentro(codigo) {
  const lista = listaActiva();
  const c = lista.find((x) => normalizarCentro(x.code) === normalizarCentro(codigo));
  if (c) return c.nombre;
  return enTitulo(codigo);
}

function estado() {
  const lista = listaActiva();
  return { origen: origenLista, centros: lista.length };
}

// Solo para pruebas: borra el estado en memoria (la caché en disco no
// se toca). Simula un arranque limpio.
function _resetear() {
  listaPanel = null;
  origenLista = 'respaldo';
  ultimoIntento = 0;
  refrescoEnCurso = null;
}

module.exports = {
  CENTROS_RESPALDO,
  cargarCache,
  actualizarDesdePanel,
  listaActiva,
  refrescarEnSegundoPlano,
  inicializar,
  resolverCentro,
  nombreCentro,
  estado,
  _resetear,
};
