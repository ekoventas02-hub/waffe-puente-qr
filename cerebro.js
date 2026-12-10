// cerebro.js — El cerebro del puente de WAFFE (WhatsApp por QR).
//
// Qué hace:
//   1. REGISTRA lo que Uriel escribe en lenguaje natural:
//      "pago realizado a Proveedor Ejemplo $150.000" -> gasto
//      "gasto de combustible $80.000"                -> gasto
//      "ingreso de Cliente Ejemplo $2.000.000"       -> ingreso
//      "venta de arena $660.000 a Cliente Ejemplo"   -> ingreso (venta)
//      "prestamo a Cliente Ejemplo $500.000"         -> prestamo
//      "viaje de Origen Ejemplo a Destino Ejemplo"   -> viaje (pregunta el valor si la ruta no esta en la tabla)
//      Si falta el monto o el tercero, lo pregunta y lo completa en el
//      siguiente mensaje. Nada se inventa: sin monto no se registra nada.
//      REGLA DEL PUENTE: un registro completo NO se guarda de inmediato.
//      Primero se muestra lo entendido y Uriel confirma con "sí".
//      Sin confirmacion no se registra nada.
//   2. RESPONDE consultas (son preguntas, nunca registros):
//      "gastos del dia" / "gastos de hoy" / "ingresos de hoy" /
//      "resumen del dia" / "saldo" / "cuentas por cobrar" /
//      "cuanto me debe Cliente Ejemplo" / "cuanto debo a Proveedor Ejemplo" /
//      "flete de Origen Ejemplo a Destino Ejemplo"
//   3. BAUCHERES: cuando llega una foto o PDF de comprobante, el puente
//      lo lee con OCR (baucher.js) y propone el registro con tarjeta.
//      Uriel confirma o corrige antes de registrar; la foto queda
//      guardada como respaldo junto al movimiento.
//   4. Todo lo que registra queda en data/movimientos.json y
//      data/viajes.json, que son LOS MISMOS archivos que muestra la
//      app web (el panel). Lo que entra por WhatsApp aparece en la
//      web automaticamente, y viceversa.
//   3. Todo lo que registra queda en data/movimientos.json y
//      data/viajes.json, que son LOS MISMOS archivos que muestra la
//      app web (el panel). Lo que entra por WhatsApp aparece en la
//      web automaticamente, y viceversa.
//
// Sin modelo externo: todo es codigo determinista, funciona sin
// internet y sin claves. Las fechas usan America/Bogota.
//
// v7.1 (2026-12-09): entiende "viaticos" (gasto) y el centro de costo
// "caja ..." en cualquier registro (gasto, pago, ingreso, venta,
// préstamo), y "pago en efectivo" (el medio va en observaciones porque
// el panel no tiene campo de medio). La tarjeta de confirmación muestra
// el centro y el medio antes del "sí". La lista de centros se pide al
// panel (ver centros.js): un centro nuevo se reconoce solo.

const store = require('./store');
const sync = require('./sync'); // envío al panel web (api/bridge.php) tras el "sí"
const centros = require('./centros'); // lista de centros de costo del panel (con caché y respaldo)
const recordatorios = require('./recordatorios'); // recordatorios por WhatsApp (v7.2)

// ---------- Utilidades ----------
function normalizar(texto) {
  return (texto || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function palabras(texto) {
  return normalizar(texto).split(' ').filter(Boolean);
}

function formatoPrecio(n) {
  // Redondeo: los valores del Excel traen decimales fantasma (13.541.999,9989).
  return '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
}

function titulo(texto) {
  return (texto || '')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

// Fecha de hoy en Bogota, formato YYYY-MM-DD
function hoyBogota() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

function fechaMasDias(iso, dias) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  return d.toISOString().slice(0, 10);
}

function fechaBonita(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${parseInt(d, 10)} ${meses[parseInt(m, 10) - 1]} ${y}`;
}

// ---------- Montos ----------
// Extrae un monto de un texto en espanol colombiano:
// "$1.500.000", "1500000", "2 millones", "1,5 millones", "50 mil".
// Devuelve { valor, resto } o null si no hay monto.
function extraerMonto(texto) {
  const t = (texto || '').trim();
  let m = t.match(/(\d+(?:[.,]\d+)?)\s*millon(?:es)?/i);
  if (m) {
    const v = Math.round(parseFloat(m[1].replace(',', '.')) * 1000000);
    return { valor: v, resto: t.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  m = t.match(/(\d+(?:[.,]\d+)?)\s*mil\b/i);
  if (m) {
    const v = Math.round(parseFloat(m[1].replace(',', '.')) * 1000);
    return { valor: v, resto: t.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  // $1.500.000 o 1.500.000 (miles con puntos)
  m = t.match(/\$?\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)/);
  if (m) {
    const num = m[1].replace(/\./g, '').replace(',', '.');
    return { valor: Math.round(parseFloat(num)), resto: t.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  // Numero plano de 4 digitos o mas: 150000, 1500000
  m = t.match(/\$?\s*(\d{4,})/);
  if (m) {
    return { valor: parseInt(m[1], 10), resto: t.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  // $ + numero chico: $500
  m = t.match(/\$\s*(\d{1,3})/);
  if (m) {
    return { valor: parseInt(m[1], 10), resto: t.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  return null;
}

// Limpia el detalle (tercero o descripcion) quitando disparadores y
// preposiciones sueltas.
function limpiarDetalle(texto, disparadores) {
  let t = normalizar(texto);
  for (const d of disparadores) {
    const re = new RegExp('^' + d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*');
    t = t.replace(re, '');
  }
  t = t.replace(/^(a|de|en|por|para|al|el|la|los|las|un|una|del)\s+/g, '');
  t = t.replace(/\s+(pesos|hoy|ayer|en efectivo|por transferencia|por nequi)$/g, '');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

// ---------- Centro de costo ("caja ...") y medio de pago (v7.1) ----------
// La "caja" solo dice de qué proyecto/centro salió el dinero: "caja
// planta Garzón" NO es un centro nuevo, es el centro existente
// PLANTA GARZÓN. La frase "caja ..." se RESUELVE contra los centros
// del panel (cost_centers; esta lista es un espejo de la del panel):
// se quita el "CAJA" inicial (y "DE"/"DEL" si sigue) y se busca
// coincidencia con un código: exacta, luego que el código empiece por
// lo que queda, luego que lo contenga. Ejemplos: "caja planta garzón"
// -> PLANTA GARZON; "caja concretos" -> CONCRETOS PYS; "caja waffe"
// -> WAFFE; "caja finca" -> FINCA.
// El movimiento guardado lleva el CÓDIGO resuelto ("PLANTA GARZON") y
// la tarjeta muestra el nombre ("Planta Garzón"). Sin coincidencia se
// guarda la frase tal cual como código nuevo (el panel la guarda igual
// con aviso); "caja" sola queda como "CAJA". Si Alejo crea un centro
// nuevo en el panel, el puente lo aprende solo en el próximo refresco
// (ver centros.js): no hay que tocar código.
// El trozo se quita del texto para que no contamine la descripción ni
// el tercero. El medio se saca de "pago en efectivo", "en efectivo",
// "por transferencia/nequi/daviplata". El panel web no tiene campo de
// medio: va en observaciones ("Medio: Efectivo").
const CENTROS = centros.CENTROS_RESPALDO; // respaldo embebido (ver centros.js)
const MEDIOS_PAGO = ['efectivo', 'transferencia', 'nequi', 'daviplata', 'tarjeta', 'bancolombia'];

// Resuelve "caja ..." contra la lista de centros del panel (ver
// centros.js): la pide al panel, con caché y respaldo embebido.
const resolverCentro = centros.resolverCentro;
const nombreCentro = centros.nombreCentro;

function extraerCentroMedio(texto) {
  let resto = (texto || '').trim();
  let centro = '';
  const mCaja = resto.match(/\bcaja((?:\s+[a-záéíóúñ]+){0,3})/i);
  if (mCaja) {
    const frase = mCaja[0].trim();
    const resuelto = resolverCentro(frase);
    // Sin coincidencia: por si el panel tiene un centro nuevo, se pide
    // la lista en segundo plano (no bloquea la respuesta; como mucho un
    // intento por minuto). El mensaje actual sigue con el respaldo.
    if (!resuelto) centros.refrescarEnSegundoPlano();
    centro = resuelto ? resuelto.code : (normalizar(frase) === 'caja' ? 'CAJA' : titulo(frase));
    resto = resto.replace(mCaja[0], ' ');
  }
  let medio = '';
  const mMedio = resto.match(new RegExp('\\bpago en\\s+(' + MEDIOS_PAGO.join('|') + ')\\b', 'i'))
    || resto.match(/\bpor\s+(transferencia|nequi|daviplata)\b/i)
    || resto.match(/\ben\s+(efectivo)\b/i);
  if (mMedio) {
    medio = titulo(mMedio[1]);
    resto = resto.replace(mMedio[0], ' ');
  }
  resto = resto.replace(/\s+/g, ' ').replace(/,\s*,/g, ',').replace(/\s*,\s*/g, ', ').replace(/^[,\s]+|[,\s]+$/g, '').trim();
  return { centro, medio, resto };
}

// Si una palabra del texto aparece en el mensaje original con tilde
// ("garzon" ... "Garzón"), se respeta la forma con tilde. Uriel escribe
// a veces la misma palabra con y sin tilde en un solo mensaje; se toma
// la mejor ortografía que él mismo usó.
function respetarAcentos(texto, referencia) {
  const ref = String(referencia || '').split(/\s+/).map((r) => r.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '')).filter(Boolean);
  return String(texto || '').split(/\s+/).filter(Boolean).map((w) => {
    const limpio = w.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, '');
    const nw = normalizar(limpio);
    const conAcento = ref.find((r) => normalizar(r) === nw && /[áéíóúñ]/.test(r));
    return conAcento || w;
  }).join(' ');
}

// Si el pendiente todavía no tiene centro o medio y el mensaje nuevo
// los trae ("120000 caja concretos"), se fusionan sin tocar lo demás.
function fusionarCentroMedio(pendiente, texto) {
  const cm = extraerCentroMedio(texto);
  if (cm.centro && !pendiente.centroCosto) pendiente.centroCosto = cm.centro;
  if (cm.medio && !pendiente.observaciones) pendiente.observaciones = 'Medio: ' + cm.medio;
  return cm.resto;
}

// ---------- Datos ----------
function leerMovimientos() { return store.leer('movimientos.json', []); }
function leerViajes() { return store.leer('viajes.json', []); }
function leerCxc() { return store.leer('cxc.json', []); }
function leerFletes() { return store.leer('fletes.json', []); }
function leerConfig() { return store.leer('config.json', {}); }

function registrarMovimiento(mov) {
  const lista = leerMovimientos();
  mov.id = store.siguienteId(lista);
  mov.fecha = mov.fecha || hoyBogota();
  mov.origen = mov.origen || 'whatsapp';
  lista.push(mov);
  store.guardar('movimientos.json', lista);
  return mov;
}

function registrarViaje(viaje) {
  const lista = leerViajes();
  viaje.id = store.siguienteId(lista);
  viaje.fecha = viaje.fecha || hoyBogota();
  viaje.origenDato = viaje.origenDato || 'whatsapp';
  lista.push(viaje);
  store.guardar('viajes.json', lista);
  return viaje;
}

// ---------- Pendientes (registro en dos mensajes) ----------
function leerPendientes() { return store.leer('pendientes.json', {}); }
function guardarPendiente(cliente, p) {
  const todos = leerPendientes();
  if (p) todos[cliente] = p; else delete todos[cliente];
  store.guardar('pendientes.json', todos);
}

// ---------- Consultas ----------
function movimientosDe(fecha, tipo) {
  return leerMovimientos().filter((m) => m.fecha === fecha && (!tipo || m.tipo === tipo));
}

function resumenDia(fecha) {
  const movs = movimientosDe(fecha);
  const suma = (tipo) => movs.filter((m) => m.tipo === tipo).reduce((a, m) => a + (m.valor || 0), 0);
  return { fecha, ingresos: suma('ingreso'), gastos: suma('gasto'), prestamos: suma('prestamo'), movs };
}

function saldoTotal() {
  const lista = leerMovimientos();
  const suma = (tipo) => lista.filter((m) => m.tipo === tipo).reduce((a, m) => a + (m.valor || 0), 0);
  return {
    ingresos: suma('ingreso'),
    gastos: suma('gasto'),
    prestamos: suma('prestamo'),
    saldo: suma('ingreso') - suma('gasto') - suma('prestamo'),
    total: lista.length,
  };
}

function cxcPendiente(clienteNorm) {
  const lista = leerCxc().filter((c) => c.estado === 'CXC');
  if (!clienteNorm) return lista;
  return lista.filter((c) => normalizar(c.cliente || '').includes(clienteNorm));
}

function pendienteProveedor(clienteNorm) {
  const viajes = leerViajes().filter((v) => normalizar(v.cliente || '').includes(clienteNorm));
  const total = viajes.reduce((a, v) => a + (v.vTotal || 0), 0);
  const abonos = viajes.reduce((a, v) => a + (v.abonos || 0), 0);
  return { viajes: viajes.length, total, abonos, pendiente: total - abonos };
}

function buscarFlete(origenNorm, destinoNorm) {
  return leerFletes().find(
    (f) =>
      normalizar(f.origen || '').includes(origenNorm) &&
      normalizar(f.destino || '').includes(destinoNorm)
  );
}

function lineaMov(m) {
  const quien = m.tercero ? ` a ${titulo(m.tercero)}` : '';
  const cc = m.centroCosto ? ` (${nombreCentro(m.centroCosto)})` : '';
  return `• ${titulo(m.descripcion || m.tipo)}${quien}: ${formatoPrecio(m.valor)}${cc}`;
}

// ---------- Conocimiento ensenado ----------
function buscarConocimiento(mensaje) {
  const lista = store.leer('knowledge.json', []);
  const norm = normalizar(mensaje);
  let mejor = null;
  let mejorPuntaje = 0;
  for (const item of lista) {
    const claves = [...(item.claves || []), item.pregunta || ''];
    let p = 0;
    for (const c of claves) {
      const cn = normalizar(c);
      if (cn && norm.includes(cn)) p += cn.split(' ').length + 1;
    }
    if (p > mejorPuntaje) { mejorPuntaje = p; mejor = item; }
  }
  return mejorPuntaje > 0 ? mejor : null;
}

// ¿El mensaje es solo una consulta (nunca registra nada)? Sirve para
// responder preguntas aunque haya un registro esperando confirmación,
// sin perder el pendiente.
function esConsultaPura(norm) {
  return (
    /^(cuanto|que)\b.*\bgast[eo]\b.*\b(hoy|ayer)\b/.test(norm) ||
    /^(cuanto|que)\b.*\b(entro|recibi|me pagaron|me consignaron)\b.*\b(hoy|ayer)\b/.test(norm) ||
    /\b(gastos? del dia|gastos? de hoy|que se gasto hoy|cuanto se gasto hoy|cuanto gaste hoy|que gaste hoy|gastos hoy|gastos? de ayer|que se gasto ayer|cuanto se gasto ayer|cuanto gaste ayer|que gaste ayer)\b/.test(norm) ||
    /\b(ingresos? del dia|ingresos? de hoy|cuanto entro hoy|que entro hoy|movimientos de hoy|resumen del dia|resumen de hoy|como va hoy|como vamos hoy)\b/.test(norm) ||
    /^saldo\b/.test(norm) || /\b(cual es el saldo|como esta el saldo|saldo total|saldo general)\b/.test(norm) ||
    /\b(cuentas por cobrar|quien me debe|pendientes por cobrar|por cobrar|cartera)\b/.test(norm) ||
    /cuanto me debe\s+/.test(norm) || /cuanto (?:debo|le debo) a\s+/.test(norm) ||
    /flete de\s+.+\s+a\s+/.test(norm) || /cuanto vale (?:el )?viaje de\s+/.test(norm) ||
    /\b(ayuda|que puedes hacer|que sabes hacer|comandos)\b/.test(norm) ||
    /^(hola|buenas|buenos dias|buenas tardes|buenas noches|hey)\b/.test(norm) ||
    /\bgracias\b/.test(norm)
  );
}

// Cierre de la tarjeta del baucher: si ya hay concepto, se pide
// confirmar; si no, se pide el motivo (solo en ese caso).
function cierreBaucher(p) {
  return p.descripcion
    ? '¿Lo registro así? Responde sí para confirmar o no para cancelar.'
    : '¿Para qué fue el pago? Escríbeme el motivo y luego confirmamos.';
}

// ---------- Cerebro interno ----------
function responderInterno(mensaje, cliente) {
  const config = leerConfig();
  const norm = normalizar(mensaje);
  const hoy = hoyBogota();
  if (!norm) return '¿Me puedes repetir? No te entendi.';

  // --- Recordatorios (v7.2): "recuérdame ...", "mis recordatorios",
  // "cancela el recordatorio". Se revisan antes que los pendientes de
  // registro: un recordatorio no es un registro ni una corrección.
  // No van al panel ni a Movimientos, solo son mensajes de WhatsApp.
  if (recordatorios.esComandoRecordatorio(mensaje, cliente)) {
    return recordatorios.procesar(mensaje, cliente, leerConfig());
  }

  // --- Pendiente en curso (falto monto o tercero en el mensaje anterior) ---
  const pendientes = leerPendientes();
  const pendiente = pendientes[cliente];
  if (pendiente) {
    // --- Confirmacion de un registro completo (texto o baucher) ---
    // Nada se registra sin que Uriel diga que si.
    if (pendiente.esperando === 'confirmar' || pendiente.esperando === 'confirmarBaucher') {
      // 1) Corrección del valor: "no, fueron 180.000".
      const monCorr = extraerMonto(mensaje);
      if (monCorr && pendiente.valor && monCorr.valor !== pendiente.valor) {
        pendiente.valor = monCorr.valor;
        if (pendiente.baucher) pendiente.baucher.monto = monCorr.valor;
        guardarPendiente(cliente, pendiente);
        return pendiente.esperando === 'confirmarBaucher'
          ? tarjetaBaucher(pendiente) + '\n' + cierreBaucher(pendiente)
          : tarjetaConfirmacion(pendiente) + '\n¿Lo registro? Responde sí para confirmar o no para cancelar.';
      }
      // 2) Cancelación clara ("no", "cancela", "no lo registres").
      if (/^(no|cancelar|cancela|olvida|olvídalo|no importa|no, gracias)\s*[.!?]*$/.test(norm) ||
          /^(no lo registres|no lo registro|no registres|no registrar)\b/.test(norm)) {
        guardarPendiente(cliente, null);
        return 'Listo, no lo registro. La foto del baucher queda guardada por si la necesitas.';
      }
      // 3) Confirmación.
      if (/^(si|sí|confirmo|confirmado|ok|dale|de acuerdo|registralo|registrarlo|claro)\b/.test(norm)) {
        if (pendiente.esperando === 'confirmarBaucher') return completarBaucher(pendiente, cliente);
        if (pendiente.tipo === 'viaje') return completarViaje(pendiente, cliente);
        return completarRegistro(pendiente, cliente);
      }
      // 4) Consulta en medio de la confirmación (p. ej. "gastos del dia"):
      // se responde sin perder el pendiente.
      if (esConsultaPura(norm)) {
        guardarPendiente(cliente, null);
        const resp = responderInterno(mensaje, cliente);
        guardarPendiente(cliente, pendiente);
        return resp + '\n\n(Pendiente: tienes un registro por confirmar. Responde sí para registrarlo o no para cancelarlo.)';
      }
      // 5) Baucher: cualquier otro texto es el concepto (o su corrección).
      // El agente junta los números del baucher con el motivo del texto
      // y muestra todo junto. No se pregunta "¿para qué fue el pago?"
      // si el texto ya trae el motivo; solo se pregunta si no hay texto.
      if (pendiente.esperando === 'confirmarBaucher') {
        const limpio = mensaje.replace(/^no[, ]+/i, '').replace(/[?"!.,;]+$/g, '').trim();
        const concepto = titulo(limpio).slice(0, 80);
        if (concepto) {
          pendiente.descripcion = concepto;
          guardarPendiente(cliente, pendiente);
        }
        return tarjetaBaucher(pendiente) + '\n' + cierreBaucher(pendiente);
      }
      return tarjetaConfirmacion(pendiente) + '\n¿Lo registro? Responde sí para confirmar o no para cancelar.';
    }
    if (/^(cancelar|cancela|olvida|no importa)\b/.test(norm)) {
      guardarPendiente(cliente, null);
      return 'Listo, lo cancelo. No se registro nada.';
    }
    if (pendiente.esperando === 'valor') {
      mensaje = fusionarCentroMedio(pendiente, mensaje);
      const mon = extraerMonto(mensaje);
      if (!mon) return '¿De cuanto fue? Escribeme solo el valor, por ejemplo: 150000';
      pendiente.valor = mon.valor;
      // Si en el mismo mensaje vino tambien el nombre o la descripcion, se aprovecha.
      const restoTxt = limpiarDetalle(mon.resto, []);
      if (pendiente.tipo === 'gasto' && pendiente.descripcion === 'Pago realizado' && !pendiente.tercero && restoTxt) {
        pendiente.tercero = titulo(restoTxt);
      } else if (pendiente.tipo === 'gasto' && !pendiente.descripcion && restoTxt) {
        pendiente.descripcion = titulo(restoTxt);
      }
      if (pendiente.tipo === 'gasto' && pendiente.descripcion === 'Pago realizado' && !pendiente.tercero) {
        pendiente.esperando = 'tercero';
        guardarPendiente(cliente, pendiente);
        return '¿A quien fue el pago?';
      }
      if (pendiente.tipo === 'gasto' && !pendiente.descripcion) {
        pendiente.esperando = 'descripcion';
        guardarPendiente(cliente, pendiente);
        return '¿En que fue el gasto?';
      }
      pendiente.esperando = null;
      return pedirConfirmacion(pendiente, cliente);
    }
    if (pendiente.esperando === 'tercero') {
      mensaje = fusionarCentroMedio(pendiente, mensaje);
      const mon = extraerMonto(mensaje);
      const restoTxt = mon ? mon.resto : mensaje;
      const nombre = limpiarDetalle(restoTxt, []);
      if (!nombre) return '¿A quien fue el pago? Escribeme el nombre.';
      pendiente.tercero = titulo(nombre);
      if (mon) pendiente.valor = mon.valor;
      if (!pendiente.valor) {
        pendiente.esperando = 'valor';
        guardarPendiente(cliente, pendiente);
        return `Pago a ${pendiente.tercero}. ¿De cuanto fue?`;
      }
      pendiente.esperando = null;
      return pedirConfirmacion(pendiente, cliente);
    }
    if (pendiente.esperando === 'descripcion') {
      mensaje = fusionarCentroMedio(pendiente, mensaje);
      const mon = extraerMonto(mensaje);
      const restoTxt = mon ? mon.resto : mensaje;
      const desc = limpiarDetalle(restoTxt, []);
      if (!desc) return '¿En que fue el gasto? Escribeme una descripcion corta.';
      pendiente.descripcion = titulo(desc);
      if (mon) pendiente.valor = mon.valor;
      if (!pendiente.valor) {
        pendiente.esperando = 'valor';
        guardarPendiente(cliente, pendiente);
        return `Gasto de ${pendiente.descripcion}. ¿De cuanto fue?`;
      }
      pendiente.esperando = null;
      return pedirConfirmacion(pendiente, cliente);
    }
    if (pendiente.esperando === 'cliente') {
      const nombre = limpiarDetalle(mensaje, ['para']);
      if (!nombre) return '¿Para que cliente es el viaje? Escribeme el nombre.';
      pendiente.viaje.cliente = titulo(nombre);
      pendiente.esperando = null;
      return pedirConfirmacionViaje(pendiente, cliente);
    }
    if (pendiente.esperando === 'valorViaje') {
      const mon = extraerMonto(mensaje);
      if (!mon) return '¿Cuanto vale el viaje? Escribeme solo el valor, por ejemplo: 330000';
      pendiente.viaje.vTotal = mon.valor;
      pendiente.viaje.vUnitario = mon.valor;
      pendiente.esperando = null;
      return pedirConfirmacionViaje(pendiente, cliente);
    }
  }

  // --- Saludos / ayuda ---
  if (/^(hola|buenas|buenos dias|buenas tardes|buenas noches|hey)\b/.test(norm)) {
    return config.saludo || 'Hola, soy el asistente de WAFFE. ¿Que necesitas?';
  }
  if (/\b(ayuda|que puedes hacer|que sabes hacer|comandos)\b/.test(norm)) {
    return (
      'Puedo hacer esto por WhatsApp:\n' +
      '• Registrar: "pago realizado a Proveedor Ejemplo $150.000", "gasto de combustible $80.000", "ingreso de Cliente Ejemplo $2.000.000", "venta de arena $660.000", "prestamo a Cliente Ejemplo $500.000". Antes de guardar te muestro lo que entendí y me confirmas con "sí".\n' +
      '• Viáticos y centro de costo: "viaticos garzon, luis cadena, 100000, caja planta Garzón". La caja que digas ("caja concretos", "caja waffe", "caja") queda como centro de costo del registro.\n' +
      '• Recordatorios: "recuérdame pagar a Luis Cadena 100.000 a las 3 de la tarde", "recuérdale a Uriel llamar a Pepe mañana a las 9". Te aviso a la hora por WhatsApp. "mis recordatorios" los lista y "cancela el recordatorio" lo borra.\n' +
      '• Baucheres: mándame la foto del comprobante (Nequi, Daviplata o banco) y te muestro lo que leí para que confirmes antes de registrar.\n' +
      '• Viajes: "viaje de Origen Ejemplo a Destino Ejemplo recebo ABC-123".\n' +
      '• Consultar: "gastos del dia", "ingresos de hoy", "resumen del dia", "saldo", "cuentas por cobrar", "cuanto me debe Cliente Ejemplo", "flete de Origen Ejemplo a Destino Ejemplo".\n' +
      'Todo queda guardado en la app web automaticamente.'
    );
  }
  if (/\bgracias\b/.test(norm)) return 'Con mucho gusto. ¿Algo mas?';
  const clavesHumano = config.pasarHumanoPalabras || [];
  if (clavesHumano.some((c) => norm.includes(normalizar(c)))) {
    return 'Claro, te paso con una persona. En un momento te atienden.';
  }

  // --- Consultas ---
  // Preguntas con "cuánto gasté / cuánto entró..." en cualquier forma:
  // son consultas, nunca un gasto o ingreso nuevo (aunque digan
  // "gasté" o "me pagaron"). La pregunta va antes que el registro.
  if (/^(cuanto|que)\b.*\bgast[eo]\b.*\b(hoy|ayer)\b/.test(norm)) {
    return norm.includes('ayer') ? textoGastosDia(fechaMasDias(hoy, -1)) : textoGastosDia(hoy);
  }
  if (/^(cuanto|que)\b.*\b(entro|recibi|me pagaron|me consignaron)\b.*\b(hoy|ayer)\b/.test(norm)) {
    const fecha = norm.includes('ayer') ? fechaMasDias(hoy, -1) : hoy;
    const r = resumenDia(fecha);
    if (!r.movs.filter((m) => m.tipo === 'ingreso').length) {
      return `El ${fechaBonita(fecha)} no hay ingresos registrados todavia.`;
    }
    const lineas = r.movs.filter((m) => m.tipo === 'ingreso').map(lineaMov).join('\n');
    return `Ingresos del ${fechaBonita(fecha)}:\n${lineas}\nTotal: ${formatoPrecio(r.ingresos)}`;
  }
  if (/\b(gastos? del dia|gastos? de hoy|que se gasto hoy|cuanto se gasto hoy|gastos hoy)\b/.test(norm)) {
    return textoGastosDia(hoy);
  }
  if (/\b(gastos? de ayer|que se gasto ayer|cuanto se gasto ayer)\b/.test(norm)) {
    return textoGastosDia(fechaMasDias(hoy, -1));
  }
  if (/\b(ingresos? del dia|ingresos? de hoy|cuanto entro hoy|que entro hoy)\b/.test(norm)) {
    const r = resumenDia(hoy);
    if (!r.movs.filter((m) => m.tipo === 'ingreso').length) {
      return `Hoy (${fechaBonita(hoy)}) no hay ingresos registrados todavia.`;
    }
    const lineas = r.movs.filter((m) => m.tipo === 'ingreso').map(lineaMov).join('\n');
    return `Ingresos de hoy (${fechaBonita(hoy)}):\n${lineas}\nTotal: ${formatoPrecio(r.ingresos)}`;
  }
  if (/\b(movimientos de hoy|resumen del dia|resumen de hoy|como va hoy|como vamos hoy)\b/.test(norm)) {
    const r = resumenDia(hoy);
    const lineas = r.movs.length ? r.movs.map(lineaMov).join('\n') + '\n' : '';
    return (
      `Resumen de hoy (${fechaBonita(hoy)}):\n${lineas}` +
      `Ingresos: ${formatoPrecio(r.ingresos)}\nGastos: ${formatoPrecio(r.gastos)}\nPrestamos: ${formatoPrecio(r.prestamos)}\n` +
      `Neto del dia: ${formatoPrecio(r.ingresos - r.gastos - r.prestamos)}`
    );
  }
  if (/^saldo\b/.test(norm) || /\b(cual es el saldo|como esta el saldo|saldo total|saldo general)\b/.test(norm)) {
    const s = saldoTotal();
    return (
      `Saldo general (todo lo registrado):\n` +
      `Ingresos: ${formatoPrecio(s.ingresos)}\nGastos: ${formatoPrecio(s.gastos)}\nPrestamos: ${formatoPrecio(s.prestamos)}\n` +
      `Saldo: ${formatoPrecio(s.saldo)}\n(${s.total} movimientos en total)`
    );
  }
  if (/\b(cuentas por cobrar|quien me debe|pendientes por cobrar|por cobrar|cartera)\b/.test(norm)) {
    const lista = cxcPendiente('');
    if (!lista.length) return 'No hay cuentas por cobrar pendientes.';
    const total = lista.reduce((a, c) => a + (c.vParcial || 0), 0);
    const lineas = lista.map((c) => `• ${titulo(c.cliente)}: ${formatoPrecio(c.vParcial)} (${titulo(c.descripcion || '')})`).join('\n');
    return `Cuentas por cobrar:\n${lineas}\nTotal por cobrar: ${formatoPrecio(total)}`;
  }
  let mDebe = norm.match(/cuanto me debe\s+(.+)/) || norm.match(/pendiente (?:de|del)\s+(.+)/);
  if (mDebe) {
    const nombre = mDebe[1].replace(/\?/g, '').trim();
    const lista = cxcPendiente(nombre);
    if (!lista.length) return `No encontre cuentas por cobrar de "${titulo(nombre)}". ¿El nombre esta bien escrito?`;
    const total = lista.reduce((a, c) => a + (c.vParcial || 0), 0);
    return `${titulo(nombre)} te debe ${formatoPrecio(total)} (${lista.length} cuenta${lista.length > 1 ? 's' : ''} pendiente${lista.length > 1 ? 's' : ''}).`;
  }
  let mDebo = norm.match(/cuanto (?:debo|le debo) a\s+(.+)/) || norm.match(/pendiente con\s+(.+)/);
  if (mDebo) {
    const nombre = mDebo[1].replace(/\?/g, '').trim();
    const p = pendienteProveedor(nombre);
    if (!p.viajes) return `No encontre viajes pendientes con "${titulo(nombre)}".`;
    return (
      `Con ${titulo(nombre)}: ${p.viajes} viajes por ${formatoPrecio(p.total)}, abonados ${formatoPrecio(p.abonos)}. ` +
      `Pendiente: ${formatoPrecio(p.pendiente)}.`
    );
  }
  let mFlete = norm.match(/flete de\s+(.+?)\s+a\s+(.+)/) || norm.match(/cuanto vale (?:el )?viaje de\s+(.+?)\s+a\s+(.+)/);
  if (mFlete) {
    const f = buscarFlete(mFlete[1].trim(), mFlete[2].trim());
    if (!f) return `No tengo esa ruta en la tabla de fletes. ¿Me confirmas origen y destino?`;
    return `Flete ${titulo(f.origen)} a ${titulo(f.destino)} (${f.km} km): ${formatoPrecio(f.redondeo || f.valorFlete)} por viaje.`;
  }

  // --- Registros ---
  // Viaje
  if (/\bviaje\b/.test(norm)) {
    return registrarViajeDesde(mensaje, norm, cliente);
  }
  // Viáticos (gasto): se revisa ANTES que "pago en ...", porque el
  // mensaje típico trae las dos cosas ("viaticos garzon, luis cadena,
  // pago en efectivo, 100.000, caja planta Garzón").
  if (/\bviaticos?\b/.test(norm)) {
    return registrarGastoDesde(mensaje, norm, cliente);
  }
  // Pago realizado / pago a / pago en ... / abono a
  if (/\b(pago realizado|pague|pago a|pago en|abono a|abone)\b/.test(norm)) {
    return registrarPagoDesde(mensaje, norm, cliente);
  }
  // Gasto
  if (/\b(gasto|gaste|gastos|viatico|viaticos)\b/.test(norm)) {
    return registrarGastoDesde(mensaje, norm, cliente);
  }
  // Ingreso
  if (/\b(ingreso|me pagaron|recibi|me consignaron|consignacion)\b/.test(norm)) {
    return registrarIngresoDesde(mensaje, norm, cliente);
  }
  // Venta
  if (/\b(venta|vendi|vendimos)\b/.test(norm)) {
    return registrarVentaDesde(mensaje, norm, cliente);
  }
  // Prestamo
  if (/\b(prestamo|preste)\b/.test(norm)) {
    return registrarPrestamoDesde(mensaje, norm, cliente);
  }

  // --- Conocimiento ensenado, y si no sabe, lo dice ---
  const saber = buscarConocimiento(mensaje);
  if (saber) return saber.respuesta;
  return (
    'No te entendi. Puedo registrar pagos, gastos, ingresos, ventas, prestamos y viajes, ' +
    'o darte los gastos del dia, el saldo y las cuentas por cobrar, y ponerte recordatorios ("recuérdame ..."). Escribe "ayuda" y te muestro como.'
  );
}

function textoGastosDia(fecha) {
  const r = resumenDia(fecha);
  const gastos = r.movs.filter((m) => m.tipo === 'gasto');
  if (!gastos.length) return `El ${fechaBonita(fecha)} no hay gastos registrados todavia.`;
  const lineas = gastos.map(lineaMov).join('\n');
  return `Gastos del ${fechaBonita(fecha)}:\n${lineas}\nTotal: ${formatoPrecio(r.gastos)}`;
}

// --- Registro: completar un pendiente guardado ---
function completarRegistro(p, cliente) {
  const mov = {
    fecha: hoyBogota(),
    descripcion: p.descripcion || '',
    tercero: p.tercero || '',
    tipo: p.tipo,
    valor: p.valor,
    pagadoPor: 'WAFFE',
    centroCosto: p.centroCosto || '',
    observaciones: p.observaciones || '',
    origen: 'whatsapp',
  };
  registrarMovimiento(mov);
  guardarPendiente(cliente, null);
  // Copia al panel web (no bloquea la respuesta; si falla, el registro
  // local queda igual y se marca el error para reintentarlo al arrancar).
  sync.enviarMovimiento(mov, cliente);
  const etiqueta = { gasto: 'Gasto', ingreso: 'Ingreso', prestamo: 'Prestamo' }[p.tipo] || 'Movimiento';
  return `${etiqueta} registrado: ${titulo(mov.descripcion)}${mov.tercero ? ` a ${titulo(mov.tercero)}` : ''} por ${formatoPrecio(mov.valor)}, hoy ${fechaBonita(mov.fecha)}. Ya quedo en la app web.`;
}

function completarViaje(p, cliente) {
  const v = p.viaje;
  v.abonos = 0;
  v.observaciones = '';
  registrarViaje(v);
  guardarPendiente(cliente, null);
  sync.enviarViaje(v, cliente); // copia al panel web (ver completarRegistro)
  return `Viaje registrado: ${titulo(v.origen)} a ${titulo(v.destino)} (${titulo(v.descripcion || 'transporte')}), ${titulo(v.cliente)}, placa ${v.placa || 'sin placa'}, valor ${formatoPrecio(v.vTotal)}. Ya quedo en la app web.`;
}

// --- Confirmacion antes de registrar ---
// Regla del puente: nada se registra sin que Uriel diga que si.
// Se muestra lo entendido y se espera la confirmacion en el siguiente
// mensaje. "gastos del dia" NUNCA llega aqui: es una consulta, no un
// registro, y se responde antes de este punto.
function tarjetaConfirmacion(p) {
  const etiqueta = { gasto: 'Gasto', ingreso: 'Ingreso', prestamo: 'Prestamo' }[p.tipo] || 'Movimiento';
  if (p.tipo === 'viaje' && p.viaje) {
    const v = p.viaje;
    return (
      `Entendí esto:\n• Viaje: ${titulo(v.origen)} a ${titulo(v.destino)}\n` +
      `• Cliente: ${titulo(v.cliente || 'sin cliente')}\n• Valor: ${formatoPrecio(v.vTotal || v.vUnitario || 0)}\n` +
      `• Fecha: hoy, ${fechaBonita(hoyBogota())}`
    );
  }
  return (
    `Entendí esto:\n• ${etiqueta}: ${titulo(p.descripcion || '')}${p.tercero ? ` a ${titulo(p.tercero)}` : ''}\n` +
    `• Valor: ${formatoPrecio(p.valor)}\n` +
    (p.centroCosto ? `• Centro de costo: ${nombreCentro(p.centroCosto)}\n` : '') +
    (p.observaciones ? `• ${p.observaciones}\n` : '') +
    `• Fecha: hoy, ${fechaBonita(hoyBogota())}`
  );
}

function pedirConfirmacion(p, cliente) {
  const pendiente = Object.assign({}, p, { esperando: 'confirmar' });
  guardarPendiente(cliente, pendiente);
  return tarjetaConfirmacion(pendiente) + '\n¿Lo registro? Responde sí para confirmar o no para cancelar.';
}

function pedirConfirmacionViaje(p, cliente) {
  const pendiente = Object.assign({}, p, { esperando: 'confirmar' });
  guardarPendiente(cliente, pendiente);
  return tarjetaConfirmacion(pendiente) + '\n¿Lo registro? Responde sí para confirmar o no para cancelar.';
}

// --- Baucheres ---
// Lo que se leyo del baucher, en forma de tarjeta para que Uriel lo
// revise. Los campos que el OCR no pudo leer se muestran como
// "no lo leí" para que Uriel los corrija con un mensaje.
function tarjetaBaucher(p) {
  const b = p.baucher || {};
  const lineas = ['Leí el baucher así:'];
  lineas.push(`• Monto: ${b.monto ? formatoPrecio(b.monto) : 'no lo leí'}`);
  lineas.push(`• Para: ${b.destinatario ? titulo(b.destinatario) : 'no lo leí'}`);
  if (b.numero) lineas.push(`• Número: ${b.numero}`);
  if (b.origen) lineas.push(`• Origen: ${titulo(b.origen)}`);
  if (b.fecha) lineas.push(`• Fecha del baucher: ${fechaBonita(b.fecha)}${b.hora ? `, ${b.hora}` : ''}`);
  if (b.referencia) lineas.push(`• Referencia: ${b.referencia}`);
  lineas.push(`• Concepto: ${p.descripcion ? titulo(p.descripcion) : 'no lo indicaste — dime para qué fue el pago'}`);
  lineas.push(`• Tipo: ${p.tipo === 'ingreso' ? 'Ingreso' : 'Gasto (pago realizado)'}`);
  const faltan = [];
  if (!b.monto) faltan.push('el monto');
  if (!b.destinatario) faltan.push('el destinatario');
  if (faltan.length) lineas.push(`No pude leer ${faltan.join(' ni ')} (la foto salió borrosa o cortada). Dime el dato y lo corrijo.`);
  return lineas.join('\n');
}

// El puente llama a esto cuando llega una foto o PDF de baucher con los
// campos ya extraidos por OCR. No registra nada: deja el pendiente en
// 'confirmarBaucher' y devuelve la tarjeta para que Uriel confirme.
function proponerBaucher(datos, cliente, meta) {
  const b = datos || {};
  if (!b.monto) {
    return 'Recibí el baucher, pero no pude leer el monto (la foto salió borrosa o cortada). ¿Me escribes el valor y a quién fue el pago? Por ejemplo: "pago realizado a Cliente Ejemplo $150.000"';
  }
  const concepto = (meta && meta.concepto) || '';
  const pendiente = {
    tipo: b.tipo || 'gasto',
    descripcion: concepto,
    tercero: b.destinatario || '',
    valor: b.monto,
    centroCosto: '',
    esperando: 'confirmarBaucher',
    baucher: {
      monto: b.monto,
      destinatario: b.destinatario || '',
      numero: b.numero || '',
      origen: b.origen || '',
      fecha: b.fecha || '',
      hora: b.hora || '',
      referencia: b.referencia || '',
      archivo: (meta && meta.archivo) || '',
    },
  };
  guardarPendiente(cliente, pendiente);
  return tarjetaBaucher(pendiente) + '\n' + cierreBaucher(pendiente);
}

function completarBaucher(p, cliente) {
  const b = p.baucher || {};
  const mov = {
    fecha: b.fecha || hoyBogota(),
    descripcion: p.descripcion || 'Pago según baucher',
    tercero: p.tercero || '',
    tipo: p.tipo || 'gasto',
    valor: p.valor,
    pagadoPor: 'WAFFE',
    centroCosto: p.centroCosto || '',
    observaciones: [b.referencia ? `Ref. ${b.referencia}` : '', b.numero ? `Cuenta ${b.numero}` : '', b.origen ? `Origen: ${b.origen}` : '', b.hora ? `Hora baucher ${b.hora}` : ''].filter(Boolean).join(' · '),
    origen: 'whatsapp',
    baucher: b.archivo || '',
    fechaBaucher: b.fecha || '',
    referencia: b.referencia || '',
    cuentaOrigen: b.origen || '',
  };
  registrarMovimiento(mov);
  guardarPendiente(cliente, null);
  sync.enviarMovimiento(mov, cliente); // copia al panel web con el baucher en base64
  const etiqueta = p.tipo === 'ingreso' ? 'Ingreso' : 'Gasto';
  return `${etiqueta} registrado: ${titulo(mov.descripcion)}${mov.tercero ? ` a ${titulo(mov.tercero)}` : ''} por ${formatoPrecio(mov.valor)}${b.referencia ? ` (ref. ${b.referencia})` : ''}. La foto del baucher quedó guardada en la app web.`;
}

// --- Registro: pago ---
function registrarPagoDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  let resto = mon ? mon.resto : mensaje;
  const cm = extraerCentroMedio(resto);
  resto = cm.resto;
  const centro = cm.centro;
  const obs = cm.medio ? 'Medio: ' + cm.medio : '';
  const nombre = limpiarDetalle(resto, ['pago realizado', 'pago', 'pague', 'abono', 'abone']);
  if (!nombre) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: 'Pago realizado', tercero: '', valor: mon ? mon.valor : null, centroCosto: centro, observaciones: obs, esperando: 'tercero' });
    if (mon) return `Listo, pago de ${formatoPrecio(mon.valor)}. ¿A quien fue el pago?`;
    return '¿A quien fue el pago y de cuanto? Por ejemplo: "pago realizado a Cliente Ejemplo $150.000"';
  }
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: 'Pago realizado', tercero: titulo(nombre), valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Pago a ${titulo(nombre)}. ¿De cuanto fue?`;
  }
  return pedirConfirmacion({ tipo: 'gasto', descripcion: 'Pago realizado', tercero: titulo(nombre), valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// --- Registro: gasto ---
function registrarGastoDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  let resto = mon ? mon.resto : mensaje;
  const cm = extraerCentroMedio(resto);
  resto = cm.resto;
  const centro = cm.centro;
  const obs = cm.medio ? 'Medio: ' + cm.medio : '';
  // Viáticos: "Viaticos garzon, luis cadena, ..." -> desc "Viáticos Garzón",
  // tercero "Luis Cadena". El primer trozo (antes de la coma) es el lugar.
  if (/\bviaticos?\b/.test(norm)) {
    return registrarViaticosDesde(resto, mensaje, mon, centro, obs, cliente);
  }
  const desc = limpiarDetalle(resto, ['gasto de', 'gasto', 'gaste']);
  if (!desc) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: '', tercero: '', valor: mon ? mon.valor : null, centroCosto: centro, observaciones: obs, esperando: 'descripcion' });
    if (mon) return `Listo, gasto de ${formatoPrecio(mon.valor)}. ¿En que fue el gasto?`;
    return '¿De cuanto fue el gasto y en que? Por ejemplo: "gasto de combustible $80.000"';
  }
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: titulo(desc), tercero: '', valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Gasto de ${titulo(desc)}. ¿De cuanto fue?`;
  }
  // Tercero opcional: "gasto de combustible en Terpel" -> no se separa; queda en descripcion.
  return pedirConfirmacion({ tipo: 'gasto', descripcion: titulo(desc), tercero: '', valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// Viáticos: el mensaje viene en trozos separados por comas:
// "Viaticos garzon, luis cadena, pago en efectivo, 100.000, caja planta Garzón"
// (el monto, la caja y el medio ya se sacaron antes de llegar aquí).
// Primer trozo = lugar ("Viaticos garzon" -> "Viáticos Garzón"); el
// siguiente trozo que parezca un nombre es la persona.
function registrarViaticosDesde(resto, mensajeOriginal, mon, centro, obs, cliente) {
  const partes = resto.split(',').map((s) => s.trim()).filter(Boolean);
  const m0 = partes[0] ? partes[0].match(/^viaticos?\s*(.*)$/i) : null;
  let lugar = m0 && m0[1] ? m0[1].replace(/^(a|de|en|para)\s+/i, '').trim() : '';
  lugar = respetarAcentos(lugar, mensajeOriginal);
  const desc = lugar ? 'Viáticos ' + titulo(lugar) : 'Viáticos';
  let tercero = '';
  for (let i = 1; i < partes.length; i++) {
    const p = normalizar(partes[i]);
    if (!p || /^(pago|efectivo|transferencia|nequi|daviplata|tarjeta|bancolombia)\b/.test(p)) continue;
    tercero = titulo(partes[i]);
    break;
  }
  if (!tercero) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: desc, tercero: '', valor: mon ? mon.valor : null, centroCosto: centro, observaciones: obs, esperando: 'tercero' });
    if (mon) return `Listo, viáticos de ${formatoPrecio(mon.valor)}${centro ? ` (${nombreCentro(centro)})` : ''}. ¿Para quién fueron?`;
    return '¿Para quién fueron los viáticos y de cuánto? Por ejemplo: "viaticos garzon, luis cadena, 100000, caja planta Garzón"';
  }
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'gasto', descripcion: desc, tercero, valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Viáticos de ${desc} para ${tercero}${centro ? ` (${nombreCentro(centro)})` : ''}. ¿De cuánto fueron?`;
  }
  return pedirConfirmacion({ tipo: 'gasto', descripcion: desc, tercero, valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// --- Registro: ingreso ---
function registrarIngresoDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  let resto = mon ? mon.resto : mensaje;
  const cm = extraerCentroMedio(resto);
  resto = cm.resto;
  const centro = cm.centro;
  const obs = cm.medio ? 'Medio: ' + cm.medio : '';
  let tercero = '';
  let desc = '';
  const mDe = limpiarDetalle(resto, ['ingreso de', 'ingreso', 'me pagaron', 'recibi', 'me consignaron', 'consignacion de', 'consignacion']);
  if (/^(me pagaron|recibi|me consignaron)\b/.test(norm)) {
    tercero = titulo(mDe);
    desc = 'Ingreso recibido';
  } else {
    tercero = titulo(mDe);
    desc = 'Ingreso';
  }
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'ingreso', descripcion: desc, tercero, valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Ingreso${tercero ? ` de ${tercero}` : ''}. ¿De cuanto fue?`;
  }
  return pedirConfirmacion({ tipo: 'ingreso', descripcion: desc, tercero, valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// --- Registro: venta ---
function registrarVentaDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  let resto = mon ? mon.resto : mensaje;
  const cm = extraerCentroMedio(resto);
  resto = cm.resto;
  const centro = cm.centro;
  const obs = cm.medio ? 'Medio: ' + cm.medio : '';
  const normResto = normalizar(resto);
  let tercero = '';
  let desc = resto;
  const mA = normResto.match(/(.+?)\s+a\s+([a-z ]+)$/);
  if (mA) {
    desc = mA[1];
    tercero = titulo(limpiarDetalle(mA[2], []));
  }
  desc = limpiarDetalle(desc, ['venta de', 'venta', 'vendi', 'vendimos']);
  if (!desc) desc = 'Venta';
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'ingreso', descripcion: 'Venta: ' + titulo(desc), tercero, valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Venta de ${titulo(desc)}${tercero ? ` a ${tercero}` : ''}. ¿Por cuanto fue?`;
  }
  return pedirConfirmacion({ tipo: 'ingreso', descripcion: 'Venta: ' + titulo(desc), tercero, valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// --- Registro: prestamo ---
function registrarPrestamoDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  let resto = mon ? mon.resto : mensaje;
  const cm = extraerCentroMedio(resto);
  resto = cm.resto;
  const centro = cm.centro;
  const obs = cm.medio ? 'Medio: ' + cm.medio : '';
  const nombre = limpiarDetalle(resto, ['prestamo a', 'prestamo', 'preste']);
  if (!nombre) {
    guardarPendiente(cliente, { tipo: 'prestamo', descripcion: 'Prestamo', tercero: '', valor: mon ? mon.valor : null, centroCosto: centro, observaciones: obs, esperando: 'tercero' });
    if (mon) return `Listo, prestamo de ${formatoPrecio(mon.valor)}. ¿A quien fue?`;
    return '¿A quien fue el prestamo y de cuanto? Por ejemplo: "prestamo a Cliente Ejemplo $500.000"';
  }
  if (!mon) {
    guardarPendiente(cliente, { tipo: 'prestamo', descripcion: 'Prestamo', tercero: titulo(nombre), valor: null, centroCosto: centro, observaciones: obs, esperando: 'valor' });
    return `Prestamo a ${titulo(nombre)}. ¿De cuanto fue?`;
  }
  return pedirConfirmacion({ tipo: 'prestamo', descripcion: 'Prestamo', tercero: titulo(nombre), valor: mon.valor, centroCosto: centro, observaciones: obs }, cliente);
}

// --- Registro: viaje ---
const MATERIALES = ['arena', 'recebo', 'triturado', 'estuco', 'pasta', 'tilosa', 'cemento', 'saran', 'sarandeada', 'normal', 'mixto', 'material', 'excavacion', 'tr', 'm3'];

function registrarViajeDesde(mensaje, norm, cliente) {
  const mon = extraerMonto(mensaje);
  const resto = mon ? mon.resto : mensaje;
  const normResto = normalizar(resto);

  // 1) Ruta conocida en la tabla de fletes (lo mas seguro)
  const flete = leerFletes().find(
    (f) => normResto.includes(normalizar(f.origen)) && normResto.includes(normalizar(f.destino))
  );
  let origenTxt, destinoTxt;
  if (flete) {
    origenTxt = flete.origen;
    destinoTxt = flete.destino;
  } else {
    const mRuta = normResto.match(/viaje de\s+(.+?)\s+a\s+(.+)/);
    if (!mRuta) {
      return 'Para registrar el viaje necesito origen y destino. Por ejemplo: "viaje de Origen Ejemplo a Destino Ejemplo recebo ABC-123"';
    }
    origenTxt = titulo(mRuta[1].trim());
    destinoTxt = mRuta[2].trim();
    // Quitar del final del destino la placa, la cantidad y el material
    const partes = destinoTxt.split(' ');
    const mat = [];
    while (partes.length) {
      const w = partes[partes.length - 1];
      if (MATERIALES.includes(w) || /^\d+$/.test(w) || /^[a-z]{3}-?\d{3}$/.test(w) || w === 'viajes' || w === 'viaje') mat.unshift(partes.pop());
      else break;
    }
    destinoTxt = titulo(partes.join(' '));
    var materialFinal = mat.filter((w) => MATERIALES.includes(w)).join(' ');
  }

  // 2) Cliente: "para X" (hasta 3 palabras, sin material/placa/numeros)
  let clienteTxt = '';
  const mPara = normResto.match(/\bpara\s+([a-z]+(?:\s+[a-z]+){0,2})/);
  if (mPara) {
    const cand = mPara[1].split(' ').filter((w) => !MATERIALES.includes(w) && !/^\d+$/.test(w));
    clienteTxt = cand.join(' ');
  }

  // 3) Placa y cantidad
  const mPlaca = mensaje.match(/\b([A-Z]{3}-?\d{3})\b/i);
  const placa = mPlaca ? mPlaca[1].toUpperCase() : '';
  const mCant = normResto.match(/(\d+)\s*viajes?/);
  const cantidad = mCant ? parseInt(mCant[1], 10) : 1;

  // 4) Material: lo que quede en el mensaje que sea material conocido
  let material = materialFinal || '';
  if (!material) {
    const sobra = normResto
      .replace(/viaje/g, '')
      .replace(normalizar(origenTxt), '')
      .replace(normalizar(destinoTxt), '')
      .replace(/\b[a-z]{3}-?\d{3}\b/g, '')
      .replace(/\d+\s*viajes?/g, '')
      .replace(/\bpara\b[\s\S]*/g, '')
      .split(' ')
      .filter((w) => MATERIALES.includes(w));
    material = sobra.join(' ') || 'transporte';
  }

  const fleteFinal = flete || buscarFlete(normalizar(origenTxt), normalizar(destinoTxt));
  const vUnit = mon ? mon.valor : (fleteFinal ? (fleteFinal.redondeo || fleteFinal.valorFlete) : null);
  if (!vUnit) {
    guardarPendiente(cliente, {
      tipo: 'viaje',
      esperando: 'valorViaje',
      viaje: { origen: titulo(origenTxt), destino: titulo(destinoTxt), cliente: titulo(clienteTxt), descripcion: titulo(material), und: 'VD', cantidad, placa, vUnitario: null, vTotal: null, recibo: '', abonos: 0, codServ: 'TR-SOB' },
    });
    return `Viaje ${titulo(origenTxt)} a ${titulo(destinoTxt)}: no tengo esa ruta en la tabla de fletes. ¿Cuanto vale el viaje?`;
  }
  const viaje = {
    origen: titulo(origenTxt),
    destino: titulo(destinoTxt),
    cliente: titulo(clienteTxt),
    descripcion: titulo(material),
    und: 'VD',
    cantidad,
    placa,
    vUnitario: vUnit,
    vTotal: vUnit * cantidad,
    recibo: '',
    abonos: 0,
    codServ: 'TR-SOB',
  };
  if (!viaje.cliente) {
    guardarPendiente(cliente, { tipo: 'viaje', esperando: 'cliente', viaje });
    return `Viaje ${titulo(origenTxt)} a ${titulo(destinoTxt)}, ${formatoPrecio(viaje.vTotal)}. ¿Para que cliente es?`;
  }
  return pedirConfirmacionViaje({ tipo: 'viaje', viaje }, cliente);
}

// --- Punto de entrada principal ---
function responder(mensaje, cliente) {
  return { respuesta: responderInterno(mensaje, cliente), modo: 'interno' };
}

// --- Ensenar en lenguaje natural ---
// "Enseña: cuando pregunten por X, responde Y"
// "Pregunta: ... Respuesta: ..."
// "Aprende que ..." / "Recuerda que ..."
function ensenar(texto, ultimaRespuesta) {
  const conocimiento = store.leer('knowledge.json', []);
  let pregunta = '';
  let respuesta = '';
  const t = (texto || '').trim();
  const m1 = t.match(/enseña:\s*cuando (te )?pregunten por (.+?),?\s*(responde|di|contesta)\s+(.+)/i);
  const m2 = t.match(/pregunta:\s*(.+?)\s*respuesta:\s*(.+)/is);
  const m3 = t.match(/(aprende que|recuerda que|ten en cuenta que)\s+(.+)/is);
  const m4 = t.match(/no,?\s*(la respuesta correcta es|asi no,?\s*es|correcto es)\s*:?\s*(.+)/is);
  if (m1) {
    pregunta = '¿' + m1[2].trim() + '?';
    respuesta = m1[4].trim().replace(/^que\s+/i, '');
  } else if (m2) {
    pregunta = m2[1].trim();
    respuesta = m2[2].trim();
  } else if (m3) {
    pregunta = m3[2].trim().slice(0, 120);
    respuesta = m3[2].trim();
  } else if (m4 && ultimaRespuesta) {
    pregunta = 'Correccion: ' + (ultimaRespuesta || '').slice(0, 120);
    respuesta = m4[2].trim();
  } else if (m4) {
    respuesta = m4[2].trim();
    pregunta = 'Correccion general';
  } else {
    return {
      ok: false,
      mensaje:
        'Para ensenarte necesito que me lo digas asi: "Enseña: cuando pregunten por los fletes, responde que el de Origen Ejemplo a Destino Ejemplo vale $330.000".',
    };
  }
  if (!respuesta) return { ok: false, mensaje: 'No entendi que respuesta debo guardar. ¿Me lo repites?' };
  const claves = palabras(pregunta + ' ' + respuesta).filter((w) => w.length > 3).slice(0, 8);
  const item = { id: store.siguienteId(conocimiento), pregunta, respuesta, claves };
  conocimiento.push(item);
  store.guardar('knowledge.json', conocimiento);
  return {
    ok: true,
    mensaje: `Aprendido. De ahora en adelante, cuando me pregunten por "${pregunta}" voy a responder: "${respuesta}"`,
    item,
  };
}

module.exports = {
  responder,
  ensenar,
  proponerBaucher,
  tarjetaBaucher,
  tarjetaConfirmacion,
  extraerMonto,
  extraerCentroMedio,
  resolverCentro,
  nombreCentro,
  CENTROS,
  normalizar,
  formatoPrecio,
  hoyBogota,
  resumenDia,
  saldoTotal,
  cxcPendiente,
  pendienteProveedor,
  buscarFlete,
  buscarConocimiento,
};
