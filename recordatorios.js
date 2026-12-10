// recordatorios.js — Recordatorios por WhatsApp para el puente WAFFE (v7.2, v7.3).
//
// v7.3: el destino se guarda como JID completo (paraJid) y el barrido
// nunca fabrica el JID a partir de dígitos. En Baileys 7.x el
// remitente puede llegar como @lid: los dígitos del LID NO son un
// teléfono y "<LID>@s.whatsapp.net" no existe (Baileys ni avisa: la
// estrofa sale vacía y sendMessage resuelve bien). Por eso el cerebro
// recibe el número resuelto (server.js) y, si un @lid llega igual al
// módulo, se manda al @lid crudo, que Baileys sí maneja. Cuando un
// recordatorio queda fallido se avisa al creador por WhatsApp, y "mis
// recordatorios" muestra también los fallidos.
//
// Uriel o Alejo le escriben al bot:
//   "recuérdame pagar a Luis Cadena 100.000 a las 3 de la tarde"
//   "recuérdame llamar a Pepe para que compre cemento mañana a las 9"
//   "recuérdale a Uriel que pague la arena en 10 minutos"
// y a esa hora el puente le manda un WhatsApp con el recordatorio:
//   "Recordatorio: pagar a Luis Cadena 100.000"
//
// Los recordatorios NO son registros: no van al panel web ni a
// Movimientos, solo son mensajes de WhatsApp. Se guardan en
// data/recordatorios.json y sobreviven a reinicios del puente: al
// arrancar se rearmar los pendientes y un barrido cada minuto manda
// los vencidos. Solo números autorizados pueden crearlos y solo se
// les manda a números autorizados (Uriel y Alejo). La creación se hace
// por WhatsApp; el chat web de pruebas no tiene número y no puede.
//
// Horas en español, en hora de Bogotá (America/Bogota, UTC-5; el
// servidor Railway está en UTC, por eso se convierte): "a las H",
// "a las H:MM", "a las H de la mañana/tarde/noche", "hoy a las H",
// "mañana a las H", "en X minutos/horas", "a las H pm/am". Si la hora
// ya pasó hoy, se asume mañana (y se dice). Sin hora, se pregunta cuál
// es y se completa con el siguiente mensaje ("a las 3"); sin texto,
// se pregunta qué recordar y se completa con el siguiente mensaje.
// Los pendientes de completar duran 30 minutos.
//
// Este módulo no requiere cerebro (cerebro lo requiere a él) ni
// Baileys: el envío lo inyecta server.js con una función
// enviar(jid, texto) que devuelve true si se mandó, false si no se
// pudo por ahora (p. ej. WhatsApp aún no conectado: se reintenta al
// minuto siguiente sin contar como fallo) y lanza si el envío falló
// de verdad (tras 5 fallos el recordatorio se marca fallido).
// Sin modelo externo: todo es código determinista.

const store = require('./store');
const listaBlanca = require('./listaBlanca');

const ARCHIVO = 'recordatorios.json';
const ARCHIVO_PENDIENTES = 'pendientes.json';
const INTERVALO_MS = 60 * 1000; // barrido cada minuto
const MAX_INTENTOS_FALLIDOS = 5;
const VIGENCIA_PENDIENTE_MS = 30 * 60 * 1000; // 30 minutos para completar hora/texto

let lista = null; // en memoria; null hasta la primera carga
let intervalo = null;
let enviarFn = null;

function digitos(n) {
  return String(n || '').replace(/\D/g, '');
}

// Normalización ligera para parsear: minúsculas, sin tildes, pero se
// conservan ':' y '.' para que "9:30" y "100.000" sobrevivan (la
// normalización de cerebro los rompería).
function normalizarLigero(texto) {
  return (texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s:.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Si una palabra del texto aparece en el mensaje original con tilde
// o mayúscula ("luis" ... "Luis"), se respeta la forma original.
// (Copia local de cerebro.respetarAcentos: este módulo no puede
// requerir cerebro, porque cerebro requiere este módulo.)
function respetarAcentos(texto, referencia) {
  const ref = String(referencia || '').split(/\s+/).map((r) => r.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '')).filter(Boolean);
  return String(texto || '').split(/\s+/).filter(Boolean).map((w) => {
    const limpio = w.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
    const nw = normalizarLigero(limpio);
    const conAcento = ref.find((r) => normalizarLigero(r) === nw && /[áéíóúñÁÉÍÓÚÑ]/.test(r));
    const conMayus = !conAcento && ref.find((r) => normalizarLigero(r) === nw && /^[A-ZÁÉÍÓÚÑ]/.test(r));
    return conAcento || conMayus || w;
  }).join(' ');
}

function capitalizar(texto) {
  const t = String(texto || '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

// ---------- Hora de Bogotá (America/Bogota, UTC-5, sin horario de verano) ----------
// El desfase se calcula con Intl para no hardcodear -5h.
function partesBogota(ms) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const p = {};
  for (const x of partes) p[x.type] = parseInt(x.value, 10);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

function desfaseBogotaMs(ms) {
  const p = partesBogota(ms);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - ms;
}

// Una hora de pared de Bogotá (y, mo, d, h, mi) -> milisegundos UTC.
function bogotaAMs(y, mo, d, h, mi) {
  const comoUtc = Date.UTC(y, mo - 1, d, h, mi);
  return comoUtc - desfaseBogotaMs(comoUtc);
}

function sumarDia(p, dias) {
  const d = new Date(Date.UTC(p.y, p.mo - 1, p.d) + dias * 86400000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// "9:00 a. m." / "3:30 p. m." (hora de pared de Bogotá)
function horaBonita(ms) {
  const p = partesBogota(ms);
  const h12 = p.h % 12 || 12;
  const suf = p.h < 12 ? 'a. m.' : 'p. m.';
  return p.mi ? `${h12}:${String(p.mi).padStart(2, '0')} ${suf}` : `${h12}:00 ${suf}`;
}

// "hoy" / "mañana" / "11 dic" (fecha de Bogotá, relativa a ahora)
function diaRelativo(cuandoMs, ahoraMs) {
  const a = partesBogota(ahoraMs);
  const b = partesBogota(cuandoMs);
  const diff = Math.round((Date.UTC(b.y, b.mo - 1, b.d) - Date.UTC(a.y, a.mo - 1, a.d)) / 86400000);
  if (diff === 0) return 'hoy';
  if (diff === 1) return 'mañana';
  return `${b.d} ${MESES[b.mo - 1]}`;
}

// "hoy a las 3:00 p. m." / "mañana a las 9:00 a. m." / "11 dic a las 9:00 a. m."
function cuandoTexto(cuandoMs, ahoraMs) {
  return `${diaRelativo(cuandoMs, ahoraMs)} a las ${horaBonita(cuandoMs)}`;
}

// ---------- Parseo de la hora ----------
// Devuelve { ok:true, cuandoMs, esManana, pasoHoy, indice, largo } o
// { ok:false }. `indice`/`largo` marcan dónde está la frase de hora
// dentro del texto, para quitarla y que quede solo el recordatorio.
function parsearTiempo(textoNorm, ahoraMs) {
  const ahora = ahoraMs || Date.now();
  const t = normalizarLigero(textoNorm);

  // Relativo: "en 10 minutos", "en 1 hora", "en una hora", "en media hora".
  const mRel = t.match(/\ben\s+(una|media|\d+(?:[.,]\d+)?)\s*(minutos?|horas?)\b/);
  if (mRel) {
    let cantidad;
    if (mRel[1] === 'una') cantidad = 1;
    else if (mRel[1] === 'media') cantidad = 0.5;
    else cantidad = parseFloat(mRel[1].replace(',', '.'));
    if (!isNaN(cantidad) && cantidad > 0) {
      const delta = cantidad * (/^minuto/.test(mRel[2]) ? 60000 : 3600000);
      return { ok: true, cuandoMs: ahora + Math.round(delta), esManana: false, pasoHoy: false, indice: mRel.index, largo: mRel[0].length };
    }
  }

  // Absoluto: "a las 3", "a las 9:30", "hoy a las 9", "mañana a las 9",
  // "a las 3 de la tarde", "a las 9 pm", "a las 12 del día".
  const mAbs = t.match(/\b(?:(hoy|manana)\s+)?a las\s+(\d{1,2})(?::(\d{1,2}))?\s*(de la\s+(manana|tarde|noche|dia)|del\s+(dia|mediodia)|am|pm)?\b/);
  if (mAbs) {
    const h = parseInt(mAbs[2], 10);
    const min = mAbs[3] ? parseInt(mAbs[3], 10) : 0;
    if (h < 1 || h > 12 || min < 0 || min > 59) return { ok: false };
    const dia = mAbs[1] || null;
    const califRaw = (mAbs[4] || '').trim();
    const calif = /manana/.test(califRaw) ? 'manana'
      : /tarde/.test(califRaw) ? 'tarde'
      : /noche/.test(califRaw) ? 'noche'
      : /dia|mediodia/.test(califRaw) ? 'dia'
      : califRaw === 'am' ? 'am'
      : califRaw === 'pm' ? 'pm'
      : null;
    return Object.assign(resolverAbsoluto(h, min, calif, dia, ahora), { indice: mAbs.index, largo: mAbs[0].length });
  }
  return { ok: false };
}

// Horas 0-23 posibles para una hora con un calificador.
function candidatos24(h, calif) {
  if (calif === 'pm' || calif === 'tarde') return [h === 12 ? 12 : h + 12];
  if (calif === 'am' || calif === 'manana') return [h === 12 ? 0 : h];
  if (calif === 'noche') {
    if (h === 12) return [0];
    if (h >= 7 && h <= 11) return [h + 12];
    return [h]; // 1-6 de la noche = madrugada
  }
  if (calif === 'dia' || calif === 'mediodia') return [12];
  if (h === 12) return [12, 0];
  return [h, h + 12]; // sin calificador: AM y PM
}

// Para "mañana" (o cuando la hora ya pasó hoy) con hora sin
// calificador: 7-11 = de la mañana, 1-6 = de la tarde, 12 = mediodía.
function preferidoManana(h, cands) {
  if (cands.length === 1) return cands[0];
  if (h >= 7 && h <= 11) return h;
  if (h >= 1 && h <= 6) return h + 12;
  return 12;
}

function resolverAbsoluto(h, min, calif, dia, ahoraMs) {
  const ah = partesBogota(ahoraMs);
  const cands = candidatos24(h, calif);
  if (dia === 'manana') {
    const fm = sumarDia(ah, 1);
    return { ok: true, cuandoMs: bogotaAMs(fm.y, fm.mo, fm.d, preferidoManana(h, cands), min), esManana: true, pasoHoy: false };
  }
  // Hoy (o sin día): la próxima ocurrencia de hoy; si ya pasó, mañana.
  const ordenados = [...cands].sort((a, b) => a - b);
  for (const h24 of ordenados) {
    const t = bogotaAMs(ah.y, ah.mo, ah.d, h24, min);
    if (t > ahoraMs) return { ok: true, cuandoMs: t, esManana: false, pasoHoy: false };
  }
  const fm = sumarDia(ah, 1);
  return { ok: true, cuandoMs: bogotaAMs(fm.y, fm.mo, fm.d, preferidoManana(h, cands), min), esManana: true, pasoHoy: true };
}

// ---------- Persistencia ----------
// data/recordatorios.json: [{ id, texto, cuandoMs, cuando (ISO),
// para, paraJid, creador, creadorJid, estado
// ('pendiente'|'enviado'|'cancelado'|'fallido'), intentos, creadoMs,
// enviadoMs }]. `para` y `creador` son dígitos (573001112233), sin
// @s.whatsapp.net; `paraJid`/`creadorJid` son el JID completo al que
// se manda (v7.3: el @lid crudo si el remitente llegó como LID).
// Los registros viejos (v7.2) no traen paraJid: el barrido lo deriva
// de `para` y lo valida antes de enviar.
function cargar() {
  if (lista) return lista;
  lista = store.leer(ARCHIVO, []);
  if (!Array.isArray(lista)) lista = [];
  return lista;
}

function guardar() {
  store.guardar(ARCHIVO, cargar());
}

function crear(datos) {
  const l = cargar();
  const rec = {
    id: store.siguienteId(l),
    texto: datos.texto,
    cuandoMs: datos.cuandoMs,
    cuando: new Date(datos.cuandoMs).toISOString(),
    para: digitos(datos.para),
    // JID completo al que se manda (v7.3): el barrido NUNCA fabrica
    // el JID a partir de dígitos. Si el creador llegó como @lid, el
    // JID es el @lid crudo (Baileys lo maneja) y NO los dígitos del
    // LID con @s.whatsapp.net, que no es un teléfono real.
    paraJid: datos.paraJid || '',
    creador: digitos(datos.creador),
    creadorJid: datos.creadorJid || '',
    estado: 'pendiente',
    intentos: 0,
    creadoMs: datos.ahoraMs || Date.now(),
    enviadoMs: null,
  };
  l.push(rec);
  guardar();
  return rec;
}

function listarPendientes(para) {
  return cargar()
    .filter((r) => r.estado === 'pendiente' && (!para || r.para === digitos(para)))
    .sort((a, b) => a.cuandoMs - b.cuandoMs);
}

function cancelar(para, filtro) {
  const p = digitos(para);
  const pendientes = listarPendientes(p);
  if (!pendientes.length) return { ok: false, razon: 'ninguno' };
  let candidatos = pendientes;
  if (filtro) {
    const f = normalizarLigero(filtro);
    candidatos = pendientes.filter((r) => normalizarLigero(r.texto).includes(f));
    if (!candidatos.length) return { ok: false, razon: 'sin coincidencia', filtro };
  }
  if (candidatos.length > 1 && !filtro) return { ok: false, razon: 'varios', lista: pendientes };
  if (candidatos.length > 1) return { ok: false, razon: 'varios', lista: candidatos };
  const rec = candidatos[0];
  rec.estado = 'cancelado';
  guardar();
  return { ok: true, rec };
}

// ¿Este JID se puede usar como destino de un recordatorio? Un @lid
// sí (Baileys lo maneja nativamente); un @s.whatsapp.net solo si sus
// dígitos tienen pinta de teléfono colombiano (10 o 12 cifras). Los
// dígitos de un LID (15 cifras) con @s.whatsapp.net NO son un
// teléfono: a ese JID no llega nada y Baileys ni siquiera avisa.
function destinoEntregable(jid) {
  const j = String(jid || '');
  if (j.endsWith('@lid')) return true;
  if (!j.endsWith('@s.whatsapp.net')) return false;
  const d = digitos(j.split('@')[0]);
  return d.length >= 10 && d.length <= 12;
}

// Cuando un recordatorio queda fallido, se avisa al creador por
// WhatsApp: sin aviso desaparece en silencio y nadie se entera de
// que no llegó. El aviso no reintenta ni cuenta como fallo.
async function avisarFallido(rec, fn, ahoraMs) {
  const avisoJid = rec.creadorJid || (rec.creador ? rec.creador + '@s.whatsapp.net' : null);
  if (!avisoJid || !fn) return;
  try {
    await fn(avisoJid, 'No pude enviarte el recordatorio: ' + rec.texto + ' (' + cuandoTexto(rec.cuandoMs, ahoraMs) + '). Puedes crearlo de nuevo.');
  } catch (e) { /* el aviso no reintenta */ }
}

// ---------- Barrido (cada minuto) ----------
// Manda los vencidos con enviarFn(jid, texto). Si devuelve false (p.
// ej. WhatsApp aún no conectado) el recordatorio queda pendiente para
// el próximo barrido, sin contar como fallo. Si lanza, cuenta un
// intento; tras 5 fallos se marca 'fallido' y ya no se reintenta.
// Cuando queda 'fallido' se avisa al creador por WhatsApp. El destino
// es el JID guardado (paraJid); un registro viejo sin paraJid cuyo
// `para` no tiene pinta de teléfono se marca fallido sin intentar el
// envío. Nunca lanza.
async function barrer(ahoraMs, enviar) {
  const ahora = ahoraMs || Date.now();
  const fn = enviar || enviarFn;
  if (!fn) return { enviados: 0, fallidos: 0 };
  const vencidos = cargar().filter((r) => r.estado === 'pendiente' && r.cuandoMs <= ahora);
  let enviados = 0;
  let fallidos = 0;
  for (const rec of vencidos) {
    // v7.3: el destino es el JID guardado en la creación, nunca uno
    // fabricado a partir de dígitos.
    const destino = rec.paraJid || (rec.para ? rec.para + '@s.whatsapp.net' : '');
    if (!destinoEntregable(destino)) {
      rec.intentos = MAX_INTENTOS_FALLIDOS;
      rec.estado = 'fallido';
      fallidos++;
      console.error('Recordatorio ' + rec.id + ' sin destino válido (' + destino + '): se marca fallido.');
      await avisarFallido(rec, fn, ahora);
      guardar();
      continue;
    }
    try {
      const ok = await fn(destino, 'Recordatorio: ' + rec.texto);
      if (ok === false) continue; // no se pudo por ahora: queda pendiente
      rec.estado = 'enviado';
      rec.enviadoMs = Date.now();
      enviados++;
    } catch (e) {
      rec.intentos = (rec.intentos || 0) + 1;
      if (rec.intentos >= MAX_INTENTOS_FALLIDOS) {
        rec.estado = 'fallido';
        fallidos++;
        await avisarFallido(rec, fn, ahora);
      }
      console.error('Recordatorio ' + rec.id + ' no se pudo enviar (' + rec.intentos + '/' + MAX_INTENTOS_FALLIDOS + '): ' + e.message);
    }
    guardar();
  }
  return { enviados, fallidos };
}

// Arranque del servidor: carga los pendientes de disco, manda los ya
// vencidos y barre cada minuto. Nunca lanza ni bloquea el arranque.
function inicializar(fn) {
  cargar();
  enviarFn = fn || null;
  barrer(Date.now(), enviarFn).catch(() => {});
  if (!intervalo) {
    intervalo = setInterval(() => { barrer(Date.now(), enviarFn).catch(() => {}); }, INTERVALO_MS);
    if (intervalo.unref) intervalo.unref();
  }
  return intervalo;
}

// ---------- Pendientes de completar (hora o texto que faltó) ----------
// Viven en pendientes.json con la clave cliente+'|recordatorio', para
// no chocar con los pendientes de registro de cerebro (que usan la
// clave cliente sola). Duran 30 minutos.
function leerPendiente(cliente) {
  const todos = store.leer(ARCHIVO_PENDIENTES, {});
  const p = todos[String(cliente || '') + '|recordatorio'];
  if (!p) return null;
  if (Date.now() - (p.creadoMs || 0) > VIGENCIA_PENDIENTE_MS) {
    borrarPendiente(cliente);
    return null;
  }
  return p;
}

function guardarPendiente(cliente, p) {
  const todos = store.leer(ARCHIVO_PENDIENTES, {});
  const clave = String(cliente || '') + '|recordatorio';
  if (p) todos[clave] = p; else delete todos[clave];
  store.guardar(ARCHIVO_PENDIENTES, todos);
}

function borrarPendiente(cliente) {
  guardarPendiente(cliente, null);
}

// ---------- Quién es quién ----------
// "Uriel" es el primer número autorizado de config.autorizados (la
// convención del puente: esa lista es el número de Uriel). El dueño
// (Alejo) es config.duenoTelefono.
function numeroUriel(config) {
  const lista = (config && config.autorizados) || [];
  for (const n of lista) {
    if (listaBlanca.esNumeroReal(n)) return digitos(n);
  }
  return '';
}

function numeroDueno(config) {
  const d = (config && config.duenoTelefono) || '';
  return listaBlanca.esNumeroReal(d) ? digitos(d) : '';
}

// JID al que se manda el recordatorio de este cliente (v7.3). Si el
// cliente llegó como @lid, se usa el @lid crudo (Baileys lo maneja) y
// NO los dígitos del LID con @s.whatsapp.net, que no es un teléfono.
function jidDestino(clienteJid, digitosPara) {
  const j = String(clienteJid || '');
  if (j.endsWith('@lid')) return j;
  return digitos(digitosPara) + '@s.whatsapp.net';
}

// ---------- Comandos ----------
// ¿El mensaje es un comando de recordatorio (o completa uno pendiente)?
// Se revisa antes que los pendientes de registro en cerebro.
function esComandoNuevo(norm) {
  return (
    /^(recuerdame|recuerda|recordame)\b/.test(norm) ||
    /^recuerdale a uriel\b/.test(norm) ||
    /\bmis recordatorios\b/.test(norm) ||
    (/^(cancela|cancelar)\b/.test(norm) && /\brecordatorio/.test(norm))
  );
}

function esComandoRecordatorio(mensaje, cliente) {
  const norm = normalizarLigero(mensaje);
  if (esComandoNuevo(norm)) return true;
  const pendiente = leerPendiente(cliente);
  if (pendiente) {
    if (/^(cancela|cancelar)\b/.test(norm)) return true;
    if (pendiente.esperando === 'horaRecordatorio' && parsearTiempo(norm, Date.now()).ok) return true;
    if (pendiente.esperando === 'textoRecordatorio' && !pareceRegistroOConsulta(norm) && !esComandoNuevo(norm)) return true;
  }
  return false;
}

// ¿El mensaje parece un registro, una consulta o un comando del
// cerebro? Si es así, no se toma como el texto de un recordatorio
// pendiente (el usuario cambió de tema y el pendiente se olvida).
function pareceRegistroOConsulta(norm) {
  return /\b(pago realizado|pague|pago a|pago en|abono a|abone|gasto|gaste|viaticos?|ingreso|me pagaron|recibi|me consignaron|consignacion|venta|vendi|vendimos|prestamo|preste|viaje|saldo|gastos? del dia|gastos? de hoy|gastos? de ayer|ingresos? del dia|ingresos? de hoy|resumen|cuanto|flete|cuentas por cobrar|ayuda|hola|buenas|buenos dias|buenas tardes|buenas noches|gracias|ensena|recuerd|mis recordatorios|cancela)/.test(norm);
}

// Textos de respuesta.
function textoConfirmacion(rec, para, creador, t, ahoraMs) {
  const aQuien = para === creador ? 'te recuerdo' : 'le recuerdo a Uriel';
  let texto = `Listo, ${aQuien} ${cuandoTexto(rec.cuandoMs, ahoraMs)}: ${rec.texto}`;
  if (t && t.pasoHoy) texto += '\n(Esa hora ya pasó hoy, queda para mañana.)';
  texto += `\nPara cancelarlo, escribe: cancela el recordatorio de ${rec.texto}`;
  return texto;
}

function textoLista(para, ahoraMs) {
  const pendientes = listarPendientes(para);
  // v7.3: los fallidos también se muestran, para que no desaparezcan
  // en silencio.
  const fallidos = cargar()
    .filter((r) => r.estado === 'fallido' && r.para === digitos(para))
    .sort((a, b) => a.cuandoMs - b.cuandoMs);
  if (!pendientes.length && !fallidos.length) return 'No tienes recordatorios pendientes.';
  let texto = '';
  if (pendientes.length) {
    const lineas = pendientes.map((r) => `• ${cuandoTexto(r.cuandoMs, ahoraMs)}: ${r.texto}`);
    texto = `Tienes ${pendientes.length} recordatorio${pendientes.length > 1 ? 's' : ''} pendiente${pendientes.length > 1 ? 's' : ''}:\n${lineas.join('\n')}`;
  }
  if (fallidos.length) {
    const lf = fallidos.map((r) => `• ${cuandoTexto(r.cuandoMs, ahoraMs)}: ${r.texto} (no se pudo enviar)`);
    texto += (texto ? '\n' : '') + `No se pudo enviar ${fallidos.length > 1 ? 'los siguientes' : 'el siguiente'}:\n${lf.join('\n')}`;
  }
  return texto;
}

function textoCancelar(para, filtro, ahoraMs) {
  const r = cancelar(para, filtro);
  if (r.ok) return `Listo, cancelé el recordatorio: ${r.rec.texto} (${cuandoTexto(r.rec.cuandoMs, ahoraMs)}).`;
  if (r.razon === 'ninguno') return 'No tienes recordatorios pendientes.';
  if (r.razon === 'sin coincidencia') return `No encontré ningún recordatorio pendiente que diga "${filtro}".`;
  const lineas = r.lista.map((x) => `• ${cuandoTexto(x.cuandoMs, ahoraMs)}: ${x.texto}`);
  return `Tienes ${r.lista.length} recordatorios pendientes. ¿Cuál cancelo?\n${lineas.join('\n')}\nEscríbeme: cancela el recordatorio de ...`;
}

// Punto de entrada principal (lo llama cerebro). Devuelve el texto de
// respuesta, o null si el mensaje no es un recordatorio.
function procesar(mensaje, cliente, config, ahoraMs) {
  const ahora = ahoraMs || Date.now();
  const norm = normalizarLigero(mensaje);
  const creador = digitos(cliente);
  // v7.3: JID completo del creador (el @lid crudo si llegó como LID).
  const creadorJid = jidDestino(cliente, creador);
  const cfg = config || {};
  const pendiente = leerPendiente(cliente);

  // (A) Lista y cancelación: siempre, aunque haya un pendiente.
  if (/\bmis recordatorios\b/.test(norm)) {
    if (!creador) return 'Los recordatorios solo funcionan por WhatsApp.';
    return textoLista(creador, ahora);
  }
  const mCancela = norm.match(/^(cancela|cancelar)\b(?:\s+el)?\s*recordatorio(?:\s+de\s+(.+))?/);
  if (mCancela) {
    if (!creador) return 'Los recordatorios solo funcionan por WhatsApp.';
    borrarPendiente(cliente);
    return textoCancelar(creador, (mCancela[2] || '').trim(), ahora);
  }

  // (B) Completar un pendiente de hora con el siguiente mensaje.
  if (pendiente && pendiente.esperando === 'horaRecordatorio' && !esComandoNuevo(norm)) {
    if (/^(cancela|cancelar)\b/.test(norm)) {
      borrarPendiente(cliente);
      return 'Listo, lo cancelo. No quedó ningún recordatorio.';
    }
    const t = parsearTiempo(norm, ahora);
    if (t.ok) {
      borrarPendiente(cliente);
      const rec = crear({ texto: pendiente.texto, cuandoMs: t.cuandoMs, para: pendiente.para, paraJid: pendiente.paraJid, creador: pendiente.creador, creadorJid: pendiente.creadorJid, ahoraMs: ahora });
      return textoConfirmacion(rec, pendiente.para, pendiente.creador, t, ahora);
    }
    return '¿A qué hora te lo recuerdo? Escríbeme la hora, por ejemplo: a las 3 de la tarde.';
  }

  // (C) Completar un pendiente de texto con el siguiente mensaje.
  if (pendiente && pendiente.esperando === 'textoRecordatorio' && !esComandoNuevo(norm)) {
    if (/^(cancela|cancelar)\b/.test(norm)) {
      borrarPendiente(cliente);
      return 'Listo, lo cancelo. No quedó ningún recordatorio.';
    }
    if (!pareceRegistroOConsulta(norm)) {
      borrarPendiente(cliente);
      let texto = String(mensaje || '').trim().replace(/^que\s+/i, '').replace(/[?.!,;]+$/g, '').trim();
      texto = capitalizar(texto);
      const rec = crear({ texto, cuandoMs: pendiente.cuandoMs, para: pendiente.para, paraJid: pendiente.paraJid, creador: pendiente.creador, creadorJid: pendiente.creadorJid, ahoraMs: ahora });
      return textoConfirmacion(rec, pendiente.para, pendiente.creador, { pasoHoy: false }, ahora);
    }
    borrarPendiente(cliente); // era otra cosa (un registro, una consulta): se olvida y sigue el flujo normal
  }
  if (pendiente) borrarPendiente(cliente); // vencido, o reemplazado por un comando nuevo

  // (D) Nuevo recordatorio.
  const mYo = norm.match(/^(recuerdame|recuerda|recordame)\b\s*/);
  const mUriel = norm.match(/^recuerdale a uriel\b\s*/);
  if (!mYo && !mUriel) return null;
  if (!creador) return 'Los recordatorios solo funcionan por WhatsApp.';
  const urielDigitos = mUriel ? numeroUriel(cfg) : '';
  const para = mUriel ? (urielDigitos || creador) : creador;
  // v7.3: JID de destino. Para "recuérdale a Uriel" es el número de
  // Uriel; para "recuérdame" es el JID del que escribe (el @lid crudo
  // si llegó como LID).
  const paraJid = urielDigitos ? urielDigitos + '@s.whatsapp.net' : creadorJid;
  let resto = norm.slice((mYo || mUriel)[0].length).trim().replace(/^que\s+/, '');
  const t = parsearTiempo(resto, ahora);
  let texto = resto;
  if (t.ok) {
    texto = (resto.slice(0, t.indice) + ' ' + resto.slice(t.indice + t.largo)).replace(/\s+/g, ' ').trim();
  }
  texto = texto.replace(/\s*por favor\s*$/i, '').replace(/^[,\s]+|[,\s]+$/g, '').trim();
  const textoBonito = capitalizar(respetarAcentos(texto, mensaje));

  if (!textoBonito && !t.ok) {
    return '¿Qué te recuerdo y a qué hora? Por ejemplo: "recuérdame pagar a Luis Cadena 100.000 a las 3 de la tarde".';
  }
  if (!textoBonito) {
    guardarPendiente(cliente, { esperando: 'textoRecordatorio', cuandoMs: t.cuandoMs, para, paraJid, creador, creadorJid, creadoMs: ahora });
    return `¿Qué te recuerdo ${cuandoTexto(t.cuandoMs, ahora)}? Escríbeme el mensaje del recordatorio.`;
  }
  if (!t.ok) {
    guardarPendiente(cliente, { esperando: 'horaRecordatorio', texto: textoBonito, para, paraJid, creador, creadorJid, creadoMs: ahora });
    return '¿A qué hora te lo recuerdo? Escríbeme la hora, por ejemplo: a las 3 de la tarde.';
  }
  const rec = crear({ texto: textoBonito, cuandoMs: t.cuandoMs, para, paraJid, creador, creadorJid, ahoraMs: ahora });
  return textoConfirmacion(rec, para, creador, t, ahora);
}

// Solo para pruebas: borra el estado en memoria (el archivo en disco
// no se toca). Simula un arranque limpio.
function _resetear() {
  lista = null;
  intervalo = null;
  enviarFn = null;
}

module.exports = {
  ARCHIVO,
  INTERVALO_MS,
  MAX_INTENTOS_FALLIDOS,
  VIGENCIA_PENDIENTE_MS,
  normalizarLigero,
  respetarAcentos,
  capitalizar,
  partesBogota,
  bogotaAMs,
  horaBonita,
  diaRelativo,
  cuandoTexto,
  parsearTiempo,
  cargar,
  guardar,
  crear,
  listarPendientes,
  cancelar,
  barrer,
  inicializar,
  leerPendiente,
  numeroUriel,
  numeroDueno,
  jidDestino,
  destinoEntregable,
  esComandoNuevo,
  esComandoRecordatorio,
  pareceRegistroOConsulta,
  procesar,
  _resetear,
};
