// conceptos.js — Textos que pueden ser el concepto de un baucher.
//
// Uriel siempre sube el baucher CON un texto diciendo para qué fue el
// pago ("Abono diseños web"). Ese texto puede venir:
//   1. como caption de la foto,
//   2. como mensaje de texto justo ANTES de la foto,
//   3. como mensaje de texto justo DESPUÉS de la foto.
// Para el caso 2, el puente guarda aquí el último texto que el
// cerebro no entendió como comando (un texto suelto como "Abono
// diseños web" es casi seguro el motivo de un pago) y lo usa como
// concepto cuando llega la foto, si no pasaron más de 5 minutos.
// Para el caso 3, el cerebro toma el texto como concepto cuando
// Uriel lo escribe mientras el baucher espera confirmación.
// Solo en memoria: si el puente se reinicia, se pierde, y Uriel
// escribe el motivo de nuevo. Ventana corta a propósito: un texto
// viejo no debe pegarse a un baucher nuevo.

const VENTANA_MS = 5 * 60 * 1000; // 5 minutos

const mapa = new Map(); // jid -> { texto, cuando }

function guardar(jid, texto) {
  if (!jid || !texto) return;
  mapa.set(jid, { texto: String(texto).trim(), cuando: Date.now() });
}

// Toma el concepto reciente de ese remitente, si lo hay y sigue
// vigente. Se consume: no se reutiliza para otro baucher.
function tomarReciente(jid) {
  const e = mapa.get(jid);
  if (!e) return '';
  mapa.delete(jid);
  if (Date.now() - e.cuando > VENTANA_MS) return '';
  return e.texto;
}

// ¿Este texto parece un concepto suelto (el cerebro no lo entendió
// como comando ni como pregunta)? Esos son los que se guardan.
function esCandidato(respuesta) {
  return /^No te entendi/.test(respuesta || '');
}

module.exports = { guardar, tomarReciente, esCandidato, VENTANA_MS };
