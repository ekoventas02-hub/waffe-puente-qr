// server.js — Puente WhatsApp -> app web de WAFFE J&G Ingeniería.
//
// Dos partes que comparten LOS MISMOS datos (carpeta data/):
//   1. App web en http://localhost:3000 — movimientos, resumen, viajes,
//      cuentas por cobrar, fletes y configuracion. Todo lo que entra por
//      WhatsApp aparece aqui automaticamente, y viceversa.
//   2. Puente de WhatsApp por QR (Baileys): registra pagos, gastos,
//      ingresos, ventas, prestamos y viajes desde el lenguaje natural,
//      responde consultas (gastos del dia, saldo, cuentas por cobrar)
//      y lee baucheres (fotos y PDF) con OCR. Nada se registra sin que
//      Uriel confirme con "sí".
//
// SOLO atiende al numero de Uriel (config.autorizados en config.json).
// Si la lista esta vacia o solo tiene el ejemplo, no atiende a nadie.
//
// Para arrancar:  npm install   y luego   node server.js
// El QR se escanea con el celular desde el panel (pestana WhatsApp).
// PILOTO con un numero de prueba: el QR no es oficial y WhatsApp
// puede bloquear el numero si se automatiza el principal.
// El puente es un proceso que debe estar prendido siempre (Node):
// no corre en hosting compartido.

const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const agent = require('./cerebro');
const listaBlanca = require('./listaBlanca');
const baucher = require('./baucher');
const conceptos = require('./conceptos');
const sync = require('./sync'); // envío de registros al panel web (api/bridge.php)
const auth = require('./auth'); // inicio de sesión con clave del panel web (PANEL_PASSWORD)
const centros = require('./centros'); // lista de centros de costo del panel (con caché y respaldo)
const recordatorios = require('./recordatorios'); // recordatorios por WhatsApp (v7.2)

// La clave del puente NUNCA se devuelve por el API: en GET /api/config
// se muestra tapada con estos puntos. Al guardar, si viene este mismo
// valor se ignora (queda la clave que ya estaba).
const MASCARA_CLAVE = '••••••••';

// Logger silencioso para Baileys (pino viene con Baileys). Si no
// estuviera, se usa un objeto que no hace nada pero no rompe.
let registroLog;
try {
  registroLog = require('pino')({ level: 'silent' });
} catch (e) {
  registroLog = { info: () => {}, debug: () => {}, warn: () => {}, error: () => {}, child: function () { return this; } };
}

const PUERTO = process.env.PORT || 3000;
const DIR_DATOS = process.env.DATA_DIR || __dirname;
const PUBLICO = path.join(__dirname, 'public');

// ---- Estado de WhatsApp ----
const wa = { estado: 'sin iniciar', qr: null, numero: null, detalle: '' };
let sock = null;
let reintentando = false;

// Historial corto por cliente (solo en memoria).
const historiales = new Map();
function historialDe(cliente) {
  if (!historiales.has(cliente)) historiales.set(cliente, []);
  return historiales.get(cliente);
}
function agregarHistorial(cliente, rol, texto) {
  const h = historialDe(cliente);
  h.push({ role: rol, content: texto });
  if (h.length > 10) h.splice(0, h.length - 10);
}

// ---- Numeros autorizados ----
// Regla del puente: SOLO config.autorizados (y el dueno) pueden
// registrar y consultar. Si la lista esta vacia o solo tiene el
// ejemplo "57XXXXXXXXXX", NADIE esta autorizado: el puente no atiende
// a nadie por WhatsApp hasta que se escriba el numero real de Uriel.
function autorizado(numero) {
  return listaBlanca.autorizado(numero, store.leer('config.json', {}));
}
function esDueno(numero) {
  const config = store.leer('config.json', {});
  const dueno = listaBlanca.digitos(config.duenoTelefono || '');
  return dueno && listaBlanca.esNumeroReal(config.duenoTelefono) && numero === dueno;
}

// Descarga de medios de Baileys (se asigna al iniciar WhatsApp).
let descargarMedio = null;

// ---- Conexion WhatsApp (Baileys) ----
// v7.5: al cerrar sesion (desde el celular o con el boton del panel) el
// puente borra la sesion guardada y genera un QR nuevo SOLO, sin reiniciar
// el servidor ni borrar carpetas a mano.
function programarQRNuevo() {
  if (reintentando) return;
  reintentando = true;
  wa.estado = 'iniciando';
  wa.qr = null;
  wa.numero = null;
  wa.detalle = 'Generando un QR nuevo automaticamente...';
  setTimeout(() => { reintentando = false; iniciarWhatsApp(); }, 2000);
}

async function iniciarWhatsApp() {
  let Baileys;
  let QRCode;
  try {
    // Baileys 7.x es ESM-only: se carga con import() dinámico para que el
    // puente (CommonJS) siga funcionando en Node 18+ sin convertirlo a ESM.
    // (En Node 22+ el require() también funcionaría, pero el import() es
    // seguro en todas las versiones que acepta el puente.)
    Baileys = await import('@whiskeysockets/baileys');
    QRCode = require('qrcode');
  } catch (e) {
    wa.estado = 'no instalado';
    wa.detalle = 'Falta instalar las dependencias: ejecuta "npm install" y reinicia.';
    return;
  }

  const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = Baileys;
  descargarMedio = Baileys.downloadMediaMessage;

  try {
    const { state, saveCreds } = await useMultiFileAuthState(path.join(DIR_DATOS, 'auth'));
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({ version, auth: state, printQRInTerminal: false });
    wa.estado = 'iniciando';

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        try {
          wa.qr = await QRCode.toDataURL(qr);
        } catch (e) {
          wa.qr = null;
        }
        wa.estado = 'esperando_qr';
        wa.detalle = 'Escanea el QR con WhatsApp en tu celular (Ajustes > Dispositivos vinculados).';
      }
      if (connection === 'open') {
        wa.estado = 'conectado';
        wa.qr = null;
        // En 7.x sock.user.id puede ser un LID; phoneNumber trae el número.
        const idUsuario = (sock.user && (sock.user.phoneNumber || sock.user.id)) || '';
        wa.numero = idUsuario.split(':')[0].split('@')[0];
        wa.detalle = 'Conectado a WhatsApp.';
      }
      if (connection === 'close') {
        const codigo = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode
          : 0;
        wa.qr = null;
        if (codigo === DisconnectReason.loggedOut) {
          try { fs.rmSync(path.join(DIR_DATOS, 'auth'), { recursive: true, force: true }); } catch (e) {}
          programarQRNuevo();
          wa.detalle = 'Se cerró la sesión desde el celular. Generando un QR nuevo automaticamente...';
        } else {
          wa.estado = 'reconectando';
          wa.detalle = 'Se perdió la conexión. Reintentando...';
          if (!reintentando) {
            reintentando = true;
            setTimeout(() => { reintentando = false; iniciarWhatsApp(); }, 5000);
          }
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
      for (const msg of messages || []) {
        try {
          await atenderMensajeWhatsApp(msg);
        } catch (e) {
          console.error('Error atendiendo mensaje:', e.message);
        }
      }
    });
  } catch (e) {
    wa.estado = 'error';
    wa.detalle = 'No se pudo iniciar WhatsApp: ' + e.message;
  }
}

function textoDeMensaje(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    (m.extendedTextMessage && m.extendedTextMessage.text) ||
    (m.imageMessage && m.imageMessage.caption) ||
    (m.videoMessage && m.videoMessage.caption) ||
    ''
  );
}

async function atenderMensajeWhatsApp(msg) {
  if (!msg.message) return;
  if (msg.key.fromMe) return;
  if (msg.key.remoteJid === 'status@broadcast') return;
  // Solo chats 1 a 1. En Baileys 7.x el remitente puede venir como LID
  // (@lid) en vez de número (@s.whatsapp.net); el número se resuelve
  // desde remoteJidAlt. Si no se puede resolver, se ignora el mensaje.
  const numero = listaBlanca.numeroRemitente(msg.key);
  if (!numero) return;
  const jid = msg.key.remoteJid;
  // v7.4: clave canónica para el cerebro = número resuelto.
  // En Baileys 7.x el mismo remitente puede llegar como @lid en un
  // mensaje y como @s.whatsapp.net en el siguiente. Si el baucher se
  // guarda con una clave y el "sí" llega con la otra, la confirmación
  // no encuentra el pendiente y responde "No te entendi" sin registrar
  // nada (caso del 10 dic 2026: baucher $15.000 de Uriel). Las respuestas
  // y el historial siguen usando el jid crudo, que sí sirve para responder.
  const cliente = numero + '@s.whatsapp.net';
  // Solo Uriel: los demas se ignoran en silencio (ni se les responde).
  if (!autorizado(numero)) {
    console.log('Mensaje ignorado de numero no autorizado: ' + numero);
    return;
  }

  const m = msg.message;
  const esImagen = !!m.imageMessage;
  const esPdf = !!(m.documentMessage && String(m.documentMessage.mimetype || '').includes('pdf'));

  // --- Baucher: foto o PDF de comprobante ---
  if (esImagen || esPdf) {
    await atenderBaucher(msg, jid, esPdf, cliente);
    return;
  }

  const texto = textoDeMensaje(msg).trim();
  if (!texto) return;

  let respuesta;
  if (esDueno(numero) && /^enseña:/i.test(texto)) {
    const r = agent.ensenar(texto.replace(/^enseña:/i, '').trim(), '');
    respuesta = r.mensaje;
  } else {
    // v7.3/v7.4: el cerebro recibe el NÚMERO resuelto, no el JID crudo.
    // Si el remitente llegó como @lid, el cerebro guardaría los
    // dígitos del LID como si fueran el teléfono y los recordatorios
    // se mandarían a un JID que no existe (el @lid solo sirve para
    // responder). La respuesta, el historial y los baucheres siguen
    // usando el jid crudo.
    const r = agent.responder(texto, cliente);
    respuesta = r.respuesta;
    agregarHistorial(jid, 'user', texto);
    agregarHistorial(jid, 'assistant', respuesta);
    // Texto suelto que el cerebro no entendió como comando: casi
    // seguro es el motivo de un pago. Se guarda 5 minutos por si
    // enseguida llega la foto del baucher. v7.4: con la clave canónica,
    // para que el baucher lo encuentre aunque la foto llegue como @lid.
    if (conceptos.esCandidato(respuesta)) {
      conceptos.guardar(cliente, texto);
      respuesta += '\n\nSi esto es el motivo de un pago, mándame la foto del baucher y lo junto con esto.';
    }
  }

  if (respuesta && sock) {
    await sock.sendMessage(jid, { text: respuesta });
  }
}

// --- Baucheres por WhatsApp ---
// Descarga la foto o el PDF, lo lee con el lector configurado
// (baucher.leerBaucher: 'ocr' por defecto, 'vision' despues) y le
// muestra a Uriel lo leido para que confirme o corrija. Sin su "sí"
// no se registra nada. La imagen queda guardada en data/baucheres/
// como respaldo del movimiento.
async function atenderBaucher(msg, jid, esPdf, cliente) {
  // jid = JID crudo para responder por WhatsApp; cliente = clave canónica
  // (número resuelto) para el cerebro. v7.4: sin esto, si la foto llega
  // como @lid el pendiente queda guardado bajo el LID y el "sí" (que el
  // cerebro recibe con el número) no lo encuentra: "No te entendi".
  cliente = cliente || jid;
  const caption = textoDeMensaje(msg).trim();
  if (!descargarMedio || !sock) {
    await sock.sendMessage(jid, { text: 'Recibí el baucher, pero la descarga de medios no está lista. Reinicia el puente y vuelve a intentarlo.' });
    return;
  }
  let buffer;
  try {
    buffer = await descargarMedio(msg, 'buffer', {}, { logger: registroLog, reuploadRequest: sock.updateMediaMessage });
  } catch (e) {
    await sock.sendMessage(jid, { text: 'No pude descargar el baucher. ¿Me lo mandas de nuevo, por favor?' });
    return;
  }
  if (!buffer || !buffer.length) {
    await sock.sendMessage(jid, { text: 'El baucher llegó vacío. ¿Me lo mandas de nuevo, por favor?' });
    return;
  }
  const ext = esPdf ? 'pdf' : 'jpg';
  const nombre = Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  const carpeta = path.join(DIR_DATOS, 'data', 'baucheres');
  fs.mkdirSync(carpeta, { recursive: true });
  const ruta = path.join(carpeta, nombre);
  fs.writeFileSync(ruta, buffer);

  await sock.sendMessage(jid, { text: 'Recibí el baucher, lo estoy leyendo…' });
  let lectura;
  try {
    const config = store.leer('config.json', {});
    lectura = await baucher.leerBaucher(ruta, config);
  } catch (e) {
    console.error('Error leyendo baucher:', e.message);
    await sock.sendMessage(jid, { text: 'No pude leer el baucher (' + e.message + '). ¿Me escribes el valor y a quién fue el pago?' });
    return;
  }
  if (lectura.sinTexto) {
    const r = agent.proponerBaucher({ monto: null }, cliente, { archivo: nombre, concepto: caption });
    await sock.sendMessage(jid, { text: 'El PDF no trae texto (parece una foto escaneada). ¿Me mandas la foto del baucher directamente?\n\n' + r });
    return;
  }
  // El concepto viene del texto que acompaña la foto: el caption si lo
  // trae, o el mensaje de texto justo antes (mismo remitente, 5 min).
  // Si no hay texto, el agente pregunta el motivo al proponer el baucher.
  const concepto = caption
    ? caption.replace(/^[^A-Za-z0-9]+/, '').trim()
    : conceptos.tomarReciente(cliente);
  const respuesta = agent.proponerBaucher(lectura, cliente, { archivo: nombre, concepto: concepto || 'Pago según baucher' });
  await sock.sendMessage(jid, { text: respuesta });
}

// ---- Servidor web ----
function tipoContenido(ruta) {
  if (ruta.endsWith('.html')) return 'text/html; charset=utf-8';
  if (ruta.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (ruta.endsWith('.css')) return 'text/css; charset=utf-8';
  if (ruta.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

function leerCuerpo(req) {
  return new Promise((resolve) => {
    let cuerpo = '';
    req.on('data', (parte) => { cuerpo += parte; });
    req.on('end', () => {
      try { resolve(cuerpo ? JSON.parse(cuerpo) : {}); } catch (e) { resolve({}); }
    });
  });
}

// Cuerpo de un formulario: JSON o application/x-www-form-urlencoded
// (el formulario de /login manda urlencoded, como cualquier form HTML).
function leerCuerpoForm(req) {
  return new Promise((resolve) => {
    let cuerpo = '';
    req.on('data', (parte) => { cuerpo += parte; });
    req.on('end', () => {
      const tipo = String(req.headers['content-type'] || '');
      if (tipo.includes('application/json')) {
        try { resolve(cuerpo ? JSON.parse(cuerpo) : {}); } catch (e) { resolve({}); }
        return;
      }
      const obj = {};
      for (const [k, v] of new URLSearchParams(cuerpo)) obj[k] = v;
      resolve(obj);
    });
  });
}

// Página de inicio de sesión del panel. Solo clave, no hay usuario:
// el mensaje de error es siempre el mismo, no dice qué falló.
function paginaLogin(error) {
  return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Entrar — Puente WhatsApp WAFFE</title>'
    + '<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f4f6f8;color:#1c2733}'
    + '.caja{max-width:380px;margin:90px auto;background:#fff;border:1px solid #dbe2e8;border-radius:10px;padding:24px}'
    + 'h1{margin:0 0 4px;font-size:20px;color:#123a5c}p{font-size:14px;color:#5a6b7a}'
    + 'label{display:block;font-size:12px;color:#5a6b7a;margin:14px 0 4px}'
    + 'input{width:100%;padding:10px;border:1px solid #c8d3dd;border-radius:8px;font-size:15px;box-sizing:border-box}'
    + 'button{width:100%;margin-top:18px;background:#123a5c;color:#fff;border:none;padding:11px;border-radius:8px;cursor:pointer;font-size:15px}'
    + '.error{background:#fdecea;border:1px solid #f0b4b4;border-radius:8px;padding:10px 12px;font-size:14px;margin-top:14px}</style>'
    + '</head><body><div class="caja"><h1>Puente WhatsApp — WAFFE</h1>'
    + '<p>Este panel está protegido. Escribe la clave del panel para entrar.</p>'
    + '<form method="post" action="/login"><label>Clave<input type="password" name="clave" required autofocus autocomplete="current-password"></label>'
    + '<button type="submit">Entrar</button></form>'
    + (error ? '<div class="error">' + error + '</div>' : '')
    + '</div></body></html>';
}

function responderJSON(res, codigo, datos) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(datos));
}

// Resumen calculado (lo que el panel muestra y lo que el agente responde)
function calcularResumen() {
  const movs = store.leer('movimientos.json', []);
  const viajes = store.leer('viajes.json', []);
  const cxc = store.leer('cxc.json', []);
  const hoy = agent.hoyBogota();
  const suma = (lista, tipo) => lista.filter((m) => m.tipo === tipo).reduce((a, m) => a + (m.valor || 0), 0);
  const hoyLista = movs.filter((m) => m.fecha === hoy);
  const porCentro = {};
  for (const m of movs) {
    const cc = m.centroCosto || 'Sin centro';
    if (!porCentro[cc]) porCentro[cc] = { ingresos: 0, gastos: 0, prestamos: 0 };
    if (m.tipo === 'ingreso') porCentro[cc].ingresos += m.valor || 0;
    if (m.tipo === 'gasto') porCentro[cc].gastos += m.valor || 0;
    if (m.tipo === 'prestamo') porCentro[cc].prestamos += m.valor || 0;
  }
  const cxcPend = cxc.filter((c) => c.estado === 'CXC');
  const provPend = viajes.reduce((a, v) => a + ((v.vTotal || 0) - (v.abonos || 0)), 0);
  return {
    hoy,
    ingresos: suma(movs, 'ingreso'),
    gastos: suma(movs, 'gasto'),
    prestamos: suma(movs, 'prestamo'),
    saldo: suma(movs, 'ingreso') - suma(movs, 'gasto') - suma(movs, 'prestamo'),
    totalMovimientos: movs.length,
    hoyResumen: {
      ingresos: suma(hoyLista, 'ingreso'),
      gastos: suma(hoyLista, 'gasto'),
      prestamos: suma(hoyLista, 'prestamo'),
      cantidad: hoyLista.length,
    },
    porCentro,
    cxcPendiente: cxcPend.reduce((a, c) => a + (c.vParcial || 0), 0),
    cxcCantidad: cxcPend.length,
    proveedoresPendiente: provPend,
    totalViajes: viajes.length,
  };
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ruta = url.pathname;

  // ---- Inicio de sesión del panel (PANEL_PASSWORD) ----
  // Rutas públicas: solo /login y /logout. Todo lo demás exige sesión
  // cuando hay clave puesta. Sin PANEL_PASSWORD el panel sigue abierto
  // como antes y /login simplemente lleva al panel.
  if (ruta === '/login') {
    if (!auth.protegida()) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    if (req.method === 'GET') {
      if (auth.sesionValida(auth.leerTokenCookie(req))) {
        res.writeHead(302, { Location: '/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(paginaLogin(''));
      return;
    }
    if (req.method === 'POST') {
      const datos = await leerCuerpoForm(req);
      if (auth.claveCorrecta(datos.clave)) {
        const token = auth.crearSesion();
        res.writeHead(302, { Location: '/', 'Set-Cookie': auth.cabeceraCookie(token) });
        res.end();
        return;
      }
      // Mensaje genérico: no dice si falló la clave o el usuario
      // (no hay usuario, solo clave).
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(paginaLogin('La clave no es correcta. Inténtalo de nuevo.'));
      return;
    }
  }
  if (req.method === 'GET' && ruta === '/logout') {
    auth.cerrarSesion(auth.leerTokenCookie(req));
    res.writeHead(302, { Location: '/login', 'Set-Cookie': auth.cabeceraCookie('', true) });
    res.end();
    return;
  }

  // Puerta del panel: con clave puesta, sin sesión válida no entra nada
  // (ni el HTML, ni el QR, ni los baucheres). Las páginas redirigen a
  // /login; las /api/* responden 401 JSON.
  if (auth.protegida() && !auth.sesionValida(auth.leerTokenCookie(req))) {
    if (ruta.startsWith('/api/') || ruta.startsWith('/baucheres/')) {
      responderJSON(res, 401, { ok: false, error: 'Sesión requerida. Entra con la clave del panel.' });
    } else {
      res.writeHead(302, { Location: '/login' });
      res.end();
    }
    return;
  }

  // Panel principal
  if (req.method === 'GET' && (ruta === '/' || ruta === '/index.html')) {
    const html = fs.readFileSync(path.join(PUBLICO, 'index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': tipoContenido('index.html') });
    res.end(html);
    return;
  }

  // Estado de WhatsApp
  if (req.method === 'GET' && ruta === '/api/estado') {
    const config = store.leer('config.json', {});
    responderJSON(res, 200, {
      whatsapp: wa,
      puerto: PUERTO,
      // El panel muestra el botón "Salir" solo cuando hay clave puesta.
      auth: { protegida: auth.protegida() },
      listaBlanca: {
        configurada: listaBlanca.configurada(config),
        cantidad: listaBlanca.listaLimpia(config).length,
      },
      // Sincronización con el panel web (la clave nunca sale por aquí).
      sync: sync.estado(),
    });
    return;
  }

  // Ver un baucher guardado (foto del comprobante como respaldo)
  if (req.method === 'GET' && ruta.startsWith('/baucheres/')) {
    const archivo = path.basename(decodeURIComponent(ruta.slice('/baucheres/'.length)));
    const rutaArchivo = path.join(DIR_DATOS, 'data', 'baucheres', archivo);
    try {
      const datos = fs.readFileSync(rutaArchivo);
      const tipo = archivo.endsWith('.pdf') ? 'application/pdf' : archivo.endsWith('.png') ? 'image/png' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': tipo });
      res.end(datos);
    } catch (e) {
      responderJSON(res, 404, { ok: false, error: 'Baucher no encontrado.' });
    }
    return;
  }

  // Exportar movimientos a CSV (con los mismos filtros del panel)
  if (req.method === 'GET' && ruta === '/api/movimientos.csv') {
    let lista = store.leer('movimientos.json', []);
    const tipo = url.searchParams.get('tipo');
    const centro = url.searchParams.get('centro');
    const desde = url.searchParams.get('desde');
    const hasta = url.searchParams.get('hasta');
    const q = (url.searchParams.get('q') || '').toLowerCase();
    if (tipo) lista = lista.filter((m) => m.tipo === tipo);
    if (centro) lista = lista.filter((m) => (m.centroCosto || '') === centro);
    if (desde) lista = lista.filter((m) => m.fecha >= desde);
    if (hasta) lista = lista.filter((m) => m.fecha <= hasta);
    if (q) lista = lista.filter((m) => ((m.descripcion || '') + ' ' + (m.tercero || '')).toLowerCase().includes(q));
    lista = lista.slice().sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || (b.id - a.id));
    const escCsv = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lineas = ['fecha,tipo,descripcion,tercero,valor,centroCosto,origen,baucher,referencia,observaciones'];
    for (const m of lista) {
      lineas.push([m.fecha, m.tipo, m.descripcion, m.tercero, m.valor, m.centroCosto, m.origen, m.baucher || '', m.referencia || '', m.observaciones || ''].map(escCsv).join(','));
    }
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="movimientos-waffe.csv"' });
    res.end('\ufeff' + lineas.join('\r\n'));
    return;
  }

  // Resumen calculado
  if (req.method === 'GET' && ruta === '/api/resumen') {
    responderJSON(res, 200, calcularResumen());
    return;
  }

  // Configuracion
  if (ruta === '/api/config') {
    if (req.method === 'GET') {
      const cfg = store.leer('config.json', {});
      // La clave del puente se devuelve tapada (ver MASCARA_CLAVE).
      if (cfg.appBridgeKey) cfg.appBridgeKey = MASCARA_CLAVE;
      responderJSON(res, 200, cfg);
      return;
    }
    if (req.method === 'POST') {
      const datos = await leerCuerpo(req);
      // Si viene la máscara, es que no se cambió la clave: se ignora.
      if (datos.appBridgeKey === MASCARA_CLAVE) delete datos.appBridgeKey;
      if (typeof datos.appUrl === 'string') datos.appUrl = datos.appUrl.trim().replace(/\/+$/, '');
      const actual = store.leer('config.json', {});
      const nuevo = Object.assign({}, actual, datos);
      if (datos.cerebro) nuevo.cerebro = Object.assign({}, actual.cerebro || {}, datos.cerebro);
      store.guardar('config.json', nuevo);
      // La respuesta también lleva la clave tapada (la clave nunca se expone por el API).
      const resp = Object.assign({}, nuevo);
      if (resp.appBridgeKey) resp.appBridgeKey = MASCARA_CLAVE;
      responderJSON(res, 200, { ok: true, config: resp });
      return;
    }
  }

  // Reintentar el envío al panel web de los registros no sincronizados
  if (req.method === 'POST' && ruta === '/api/sync/reintentar') {
    const r = await sync.reintentarPendientes();
    responderJSON(res, 200, { ok: true, sync: r, estado: sync.estado() });
    return;
  }

  // Movimientos (la base maestra)
  if (ruta === '/api/movimientos') {
    if (req.method === 'GET') {
      let lista = store.leer('movimientos.json', []);
      const tipo = url.searchParams.get('tipo');
      const centro = url.searchParams.get('centro');
      const desde = url.searchParams.get('desde');
      const hasta = url.searchParams.get('hasta');
      const q = (url.searchParams.get('q') || '').toLowerCase();
      if (tipo) lista = lista.filter((m) => m.tipo === tipo);
      if (centro) lista = lista.filter((m) => (m.centroCosto || '') === centro);
      if (desde) lista = lista.filter((m) => m.fecha >= desde);
      if (hasta) lista = lista.filter((m) => m.fecha <= hasta);
      if (q) lista = lista.filter((m) => ((m.descripcion || '') + ' ' + (m.tercero || '')).toLowerCase().includes(q));
      lista = lista.slice().sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || (b.id - a.id));
      responderJSON(res, 200, lista.slice(0, 300));
      return;
    }
    if (req.method === 'POST') {
      const datos = await leerCuerpo(req);
      const lista = store.leer('movimientos.json', []);
      const nuevo = {
        id: store.siguienteId(lista),
        fecha: datos.fecha || agent.hoyBogota(),
        descripcion: datos.descripcion || '',
        tercero: datos.tercero || '',
        tipo: datos.tipo || 'gasto',
        valor: Number(datos.valor) || 0,
        pagadoPor: datos.pagadoPor || 'WAFFE',
        centroCosto: datos.centroCosto || '',
        observaciones: datos.observaciones || '',
        origen: 'web',
        baucher: datos.baucher || '',
        referencia: datos.referencia || '',
      };
      lista.push(nuevo);
      store.guardar('movimientos.json', lista);
      responderJSON(res, 200, { ok: true, movimiento: nuevo });
      return;
    }
  }

  // Viajes
  if (ruta === '/api/viajes') {
    if (req.method === 'GET') {
      let lista = store.leer('viajes.json', []);
      const q = (url.searchParams.get('q') || '').toLowerCase();
      if (q) lista = lista.filter((v) => ((v.cliente || '') + ' ' + (v.origen || '') + ' ' + (v.destino || '') + ' ' + (v.descripcion || '')).toLowerCase().includes(q));
      lista = lista.slice().sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || (b.id - a.id));
      responderJSON(res, 200, lista.slice(0, 300));
      return;
    }
    if (req.method === 'POST') {
      const datos = await leerCuerpo(req);
      const lista = store.leer('viajes.json', []);
      const nuevo = {
        id: store.siguienteId(lista),
        fecha: datos.fecha || agent.hoyBogota(),
        codServ: datos.codServ || 'TR-SOB',
        cliente: datos.cliente || '',
        origen: datos.origen || '',
        destino: datos.destino || '',
        descripcion: datos.descripcion || '',
        und: datos.und || 'VD',
        cantidad: Number(datos.cantidad) || 1,
        placa: datos.placa || '',
        vUnitario: Number(datos.vUnitario) || 0,
        vTotal: Number(datos.vTotal) || 0,
        recibo: datos.recibo || '',
        abonos: Number(datos.abonos) || 0,
        observaciones: datos.observaciones || '',
        origenDato: 'web',
      };
      lista.push(nuevo);
      store.guardar('viajes.json', lista);
      responderJSON(res, 200, { ok: true, viaje: nuevo });
      return;
    }
  }

  // Cuentas por cobrar
  if (req.method === 'GET' && ruta === '/api/cxc') {
    responderJSON(res, 200, store.leer('cxc.json', []));
    return;
  }

  // Fletes
  if (req.method === 'GET' && ruta === '/api/fletes') {
    responderJSON(res, 200, store.leer('fletes.json', []));
    return;
  }

  // Conocimiento (lo que le ensenaron)
  if (ruta === '/api/conocimiento') {
    if (req.method === 'GET') {
      responderJSON(res, 200, store.leer('knowledge.json', []));
      return;
    }
    if (req.method === 'POST') {
      const datos = await leerCuerpo(req);
      const lista = store.leer('knowledge.json', []);
      if (datos.id) {
        const i = lista.findIndex((k) => k.id === datos.id);
        if (i >= 0) lista[i] = Object.assign({}, lista[i], datos);
      } else {
        datos.id = store.siguienteId(lista);
        if (!datos.claves) datos.claves = [];
        lista.push(datos);
      }
      store.guardar('knowledge.json', lista);
      responderJSON(res, 200, { ok: true, conocimiento: lista });
      return;
    }
    if (req.method === 'DELETE') {
      const datos = await leerCuerpo(req);
      const lista = store.leer('knowledge.json', []).filter((k) => k.id !== datos.id);
      store.guardar('knowledge.json', lista);
      responderJSON(res, 200, { ok: true, conocimiento: lista });
      return;
    }
  }

  // Chat de prueba (web): modo "cliente" o "ensenar"
  if (req.method === 'POST' && ruta === '/api/chat') {
    const datos = await leerCuerpo(req);
    const mensaje = (datos.mensaje || '').trim();
    const modo = datos.modo === 'ensenar' ? 'ensenar' : 'cliente';
    const cliente = 'web';
    if (!mensaje) {
      responderJSON(res, 400, { ok: false, error: 'Mensaje vacío.' });
      return;
    }
    if (modo === 'ensenar') {
      const h = historialDe(cliente);
      const ultima = [...h].reverse().find((m) => m.role === 'assistant');
      const r = agent.ensenar(mensaje, ultima ? ultima.content : '');
      responderJSON(res, 200, { ok: r.ok, respuesta: r.mensaje });
      return;
    }
    const r = agent.responder(mensaje, cliente);
    agregarHistorial(cliente, 'user', mensaje);
    agregarHistorial(cliente, 'assistant', r.respuesta);
    responderJSON(res, 200, { ok: true, respuesta: r.respuesta, modo: r.modo });
    return;
  }

  // Desconectar WhatsApp (cierra la sesión; para vincular otro número)
  if (req.method === 'POST' && ruta === '/api/whatsapp/desconectar') {
    try {
      if (sock) await sock.logout();
    } catch (e) {}
    try { fs.rmSync(path.join(DIR_DATOS, 'auth'), { recursive: true, force: true }); } catch (e) {}
    programarQRNuevo();
    responderJSON(res, 200, { ok: true });
    return;
  }

  responderJSON(res, 404, { ok: false, error: 'Ruta no encontrada.' });
});

servidor.listen(PUERTO, '0.0.0.0', () => {
  console.log(`Agente de WAFFE corriendo en http://localhost:${PUERTO}`);
  console.log('Abre el panel en el navegador para ver el QR de WhatsApp.');
  // Reintento de arranque: registros de WhatsApp que no llegaron al
  // panel web (sin duplicar los ya marcados como sincronizados).
  sync.reintentarPendientes()
    .then((r) => { if (r.intentos > 0) console.log(`Sincronización con el panel: ${r.ok} enviados, ${r.fallidos} fallidos de ${r.intentos} pendientes.`); })
    .catch((e) => console.error('Error en el reintento de sincronización:', e.message));
  // Centros de costo del panel (para resolver "caja ..."): se piden al
  // arrancar y se refrescan cada hora; si el panel no responde, se usa
  // la última caché o la lista embebida de respaldo. Nunca bloquea el
  // arranque ni la conexión de WhatsApp.
  try { centros.inicializar(); } catch (e) { console.error('No se pudo iniciar la lista de centros:', e.message); }
  // Recordatorios (v7.2): al arrancar se rearmar los pendientes y cada
  // minuto se mandan los vencidos. Si WhatsApp no está conectado aún,
  // el envío devuelve false y el recordatorio queda pendiente para el
  // próximo barrido (no cuenta como fallo); si el envío falla de
  // verdad, tras 5 intentos se marca fallido. Nunca bloquea el arranque.
  try {
    recordatorios.inicializar(async (jid, texto) => {
      // v7.3: sin socket o sin conexión no se intenta el envío: el
      // recordatorio queda pendiente para el próximo barrido sin
      // quemar los 5 intentos con el socket caído.
      if (!sock || wa.estado !== 'conectado') return false;
      try {
        await sock.sendMessage(jid, { text: texto });
        return true;
      } catch (e) {
        console.error('No se pudo enviar el recordatorio a ' + jid + ': ' + e.message);
        throw e;
      }
    });
  } catch (e) { console.error('No se pudieron iniciar los recordatorios:', e.message); }
  iniciarWhatsApp();
});
