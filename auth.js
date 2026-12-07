// auth.js — Inicio de sesión con clave para el panel web del puente.
//
// El panel del puente es público cuando está en Railway (cualquiera con la
// URL ve el QR, los movimientos, los baucheres y puede cambiar la
// configuración). Con la variable de entorno PANEL_PASSWORD puesta, TODO
// el panel exige login: el HTML, todos los /api/*, el QR y los baucheres.
// Sin PANEL_PASSWORD, el panel sigue abierto como antes (uso local/PC).
//
// Solo hay clave, no hay usuario: el login compara la clave enviada con
// PANEL_PASSWORD por su SHA-256 con crypto.timingSafeEqual (nunca se
// compara la clave en claro ni se devuelve por el API). La sesión es un
// token aleatorio de 32 bytes guardado SOLO en memoria del servidor
// (al reiniciar se pierde y hay que entrar de nuevo) y viaja en una
// cookie httpOnly, SameSite=Lax, Path=/.

const crypto = require('crypto');

const PANEL_PASSWORD = process.env.PANEL_PASSWORD || '';
const COOKIE_NOMBRE = 'sesion_panel';
const SESION_MS = 30 * 24 * 3600 * 1000; // 30 días

// token -> fecha de creación (ms). Solo vive en memoria.
const sesiones = new Map();

function protegida() {
  return PANEL_PASSWORD !== '';
}

function sha256(texto) {
  return crypto.createHash('sha256').update(String(texto || ''), 'utf8').digest();
}

// Comparación segura contra tiempo: los dos SHA-256 siempre miden
// 32 bytes, así que timingSafeEqual no falla por longitud.
function claveCorrecta(claveEnviada) {
  if (!protegida()) return false;
  return crypto.timingSafeEqual(sha256(claveEnviada), sha256(PANEL_PASSWORD));
}

function crearSesion() {
  const token = crypto.randomBytes(32).toString('hex');
  sesiones.set(token, Date.now());
  return token;
}

function sesionValida(token) {
  if (!token) return false;
  const creada = sesiones.get(token);
  if (!creada) return false;
  if (Date.now() - creada > SESION_MS) {
    sesiones.delete(token);
    return false;
  }
  return true;
}

function cerrarSesion(token) {
  if (token) sesiones.delete(token);
}

function leerTokenCookie(req) {
  const cookie = req.headers && req.headers.cookie ? String(req.headers.cookie) : '';
  const partes = cookie.split(';');
  for (const parte of partes) {
    const [nombre, ...resto] = parte.trim().split('=');
    if (nombre === COOKIE_NOMBRE) return decodeURIComponent(resto.join('='));
  }
  return '';
}

function cabeceraCookie(token, borrar) {
  if (borrar) {
    return COOKIE_NOMBRE + '=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0';
  }
  return COOKIE_NOMBRE + '=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=' + Math.floor(SESION_MS / 1000);
}

module.exports = {
  COOKIE_NOMBRE,
  SESION_MS,
  protegida,
  claveCorrecta,
  crearSesion,
  sesionValida,
  cerrarSesion,
  leerTokenCookie,
  cabeceraCookie,
  // Solo para pruebas: el mapa de sesiones (probar.js lo usa para
  // simular una sesión vencida sin esperar 30 días).
  _sesiones: sesiones,
};
