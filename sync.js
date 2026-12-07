// sync.js — Sincronización del puente con el panel web de WAFFE.
//
// El puente guarda todo en sus JSON locales (data/movimientos.json y
// data/viajes.json). Este módulo, DESPUÉS de que Uriel confirma un
// registro con "sí", envía además una copia al panel web por su API
// (POST <APP_URL>/api/bridge.php con la clave X-Bridge-Key).
//
// Reglas:
//   1. El registro local NUNCA depende del envío: si no hay APP_URL,
//      no hay clave, no hay red o el panel responde 401/422/500, el
//      registro local queda igual y solo se marca el error.
//   2. Sin duplicados: un registro local se marca como sincronizado
//      SOLO tras un 200 con ok:true del API (campo appSync.estado='ok').
//      Al arrancar, se reintenta UN envío de los no sincronizados.
//      El control es la marca local; el API no hace dedup.
//   3. Las PREGUNTAS del agente (gastos del día, saldos, CXC) se
//      responden SIEMPRE desde los datos locales del puente, nunca
//      desde el API. Este módulo solo ENVÍA registros, no consulta.
//   4. Solo se sincronizan los registros con origen WhatsApp. Los que
//      se crean desde el panel web del puente (origen 'web') no se
//      envían: ya viven en el puente y no son del panel.
//
// Configuración (en este orden, manda lo primero que exista):
//   - Variables de entorno APP_URL y BRIDGE_KEY (Railway: pestaña
//     Variables del servicio). Recomendadas: no se exponen por el API.
//   - Campos appUrl y appBridgeKey de data/config.json (se ponen en la
//     pestaña Configuración del panel del puente).
// Si la clave del panel sigue siendo 'CAMBIAR_CLAVE_LARGA_ALEATORIA',
// el API responde 500 "Puente no configurado": es lo esperado, no un
// bug. Hay que poner una clave real en el config.php del panel y la
// MISMA aquí (o en la variable BRIDGE_KEY).

const fs = require('fs');
const path = require('path');
const store = require('./store');

const DIR_DATOS = process.env.DATA_DIR || __dirname;
const DIR_BAUCHERES = path.join(DIR_DATOS, 'data', 'baucheres');
const TIMEOUT_MS = 15000;
const MAX_BAUCHER_BYTES = 5 * 1024 * 1024; // 5 MB; las fotos de WhatsApp suelen ser < 500 KB

function leerConfig() {
  return store.leer('config.json', {});
}

// URL y clave del panel. Nunca se devuelve la clave en estado().
function configApp() {
  const cfg = leerConfig();
  const url = String(process.env.APP_URL || cfg.appUrl || '').trim().replace(/\/+$/, '');
  const key = String(process.env.BRIDGE_KEY || cfg.appBridgeKey || '').trim();
  const origen = process.env.APP_URL ? 'env' : (cfg.appUrl ? 'config' : 'ninguna');
  return { url, key, origen };
}

function remitenteDe(cliente) {
  const digitos = String(cliente || '').split('@')[0].replace(/\D/g, '');
  return /^\d+$/.test(digitos) ? digitos : '';
}

function payloadMovimiento(mov, remitente) {
  const p = {
    tipo_registro: 'movimiento',
    tipo: mov.tipo,
    valor: mov.valor,
    descripcion: mov.descripcion || '',
    // El API del panel exige tercero no vacío; el puente permite gastos
    // sin destinatario (p. ej. "gasto de combustible $80.000"). En ese
    // caso se manda 'SIN TERCERO' (etiqueta explícita, no una persona
    // inventada) para que el registro no se pierda.
    tercero: mov.tercero || 'SIN TERCERO',
    centroCosto: mov.centroCosto || '',
    fecha: mov.fecha,
    pagadoPor: mov.pagadoPor || 'WAFFE',
    observaciones: mov.observaciones || '',
    remitente: remitente || '',
    referencia: mov.referencia || '',
  };
  // Baucher: el puente ya tiene el archivo guardado en data/baucheres/.
  // Se manda en base64 para que el panel lo guarde en uploads/baucheres/.
  // Si no hay archivo (o no se puede leer), solo va la referencia.
  if (mov.baucher) {
    try {
      const ruta = path.join(DIR_BAUCHERES, path.basename(String(mov.baucher)));
      const stat = fs.statSync(ruta);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_BAUCHER_BYTES) {
        p.baucher_base64 = fs.readFileSync(ruta).toString('base64');
        p.baucher_nombre = path.basename(String(mov.baucher));
      }
    } catch (e) {
      // Sin archivo: el panel registra igual con la referencia.
    }
  }
  return p;
}

function payloadViaje(v, remitente) {
  const p = {
    tipo_registro: 'viaje',
    cliente: v.cliente || '',
    origen: v.origen || '',
    destino: v.destino || '',
    descripcion: v.descripcion || '',
    und: v.und || 'VD',
    cantidad: v.cantidad || 1,
    placa: v.placa || '',
    codServ: v.codServ || 'TR-SOB',
    fecha: v.fecha,
    abonos: v.abonos || 0,
    observaciones: v.observaciones || '',
    recibo: v.recibo || '',
    remitente: remitente || '',
  };
  // El panel calcula el flete desde su tabla de rutas. Si la ruta no
  // está en la tabla, usa este precio manual (el que Uriel confirmó),
  // en vez de rechazar el viaje con 422.
  if (Number(v.vUnitario) > 0) p.v_unitario_manual = Number(v.vUnitario);
  return p;
}

async function postApp(payload) {
  const conf = configApp();
  if (!conf.url || !conf.key) return { ok: false, error: 'sin configurar' };
  const ctrl = new AbortController();
  const temporizador = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(conf.url + '/api/bridge.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Key': conf.key },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const texto = await r.text();
    let datos = null;
    try { datos = JSON.parse(texto); } catch (e) {}
    if (r.status === 200 && datos && datos.ok) return { ok: true, datos };
    return { ok: false, error: (datos && datos.error) || ('HTTP ' + r.status) };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'tiempo agotado' : ('sin red: ' + e.message) };
  } finally {
    clearTimeout(temporizador);
  }
}

// Marca el estado de sincronización en el registro local (por id).
// Nunca rompe el flujo: si no encuentra el registro, no hace nada.
function marcar(archivo, id, marca) {
  try {
    const lista = store.leer(archivo, []);
    const i = lista.findIndex((x) => x.id === id);
    if (i < 0) return false;
    lista[i].appSync = marca;
    store.guardar(archivo, lista);
    return true;
  } catch (e) {
    return false;
  }
}

function marcaOk(r) {
  return { estado: 'ok', fecha: new Date().toISOString(), appId: r.datos && r.datos.id ? r.datos.id : null };
}
function marcaError(r) {
  return { estado: 'error', fecha: new Date().toISOString(), error: r.error || 'error' };
}

// Envían UN registro ya guardado localmente. Nunca lanzan excepciones:
// siempre resuelven {ok, error?}. Si no hay panel configurado, no hacen
// nada (no marcan nada: no hay nada que reintentar después).
async function enviarMovimiento(mov, cliente) {
  try {
    const conf = configApp();
    if (!conf.url || !conf.key) return { ok: false, error: 'sin configurar' };
    const r = await postApp(payloadMovimiento(mov, remitenteDe(cliente)));
    marcar('movimientos.json', mov.id, r.ok ? marcaOk(r) : marcaError(r));
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function enviarViaje(v, cliente) {
  try {
    const conf = configApp();
    if (!conf.url || !conf.key) return { ok: false, error: 'sin configurar' };
    const r = await postApp(payloadViaje(v, remitenteDe(cliente)));
    marcar('viajes.json', v.id, r.ok ? marcaOk(r) : marcaError(r));
    return r;
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Registros de WhatsApp que todavía no están en el panel.
function pendientes() {
  const movs = store.leer('movimientos.json', [])
    .filter((m) => m.origen === 'whatsapp' && (!m.appSync || m.appSync.estado !== 'ok'));
  const viajes = store.leer('viajes.json', [])
    .filter((v) => (v.origenDato === 'whatsapp' || v.origen === 'whatsapp') && (!v.appSync || v.appSync.estado !== 'ok'));
  return { movimientos: movs, viajes };
}

// Reintento de arranque: UN envío por cada registro no sincronizado.
// Secuencial para no saturar el panel. No reenvía los ya marcados ok.
async function reintentarPendientes() {
  const conf = configApp();
  if (!conf.url || !conf.key) return { intentos: 0, ok: 0, fallidos: 0, configurada: false };
  const p = pendientes();
  let ok = 0;
  let fallidos = 0;
  for (const m of p.movimientos) {
    const r = await enviarMovimiento(m, '');
    if (r.ok) ok++; else fallidos++;
  }
  for (const v of p.viajes) {
    const r = await enviarViaje(v, '');
    if (r.ok) ok++; else fallidos++;
  }
  return { intentos: p.movimientos.length + p.viajes.length, ok, fallidos, configurada: true };
}

// Estado para el panel del puente (/api/estado). La clave NUNCA sale.
function estado() {
  const conf = configApp();
  const p = pendientes();
  return {
    configurada: !!(conf.url && conf.key),
    origen: conf.origen,
    appUrl: conf.url || '',
    pendientes: p.movimientos.length + p.viajes.length,
  };
}

module.exports = {
  configApp,
  estado,
  pendientes,
  enviarMovimiento,
  enviarViaje,
  reintentarPendientes,
  payloadMovimiento,
  payloadViaje,
};
