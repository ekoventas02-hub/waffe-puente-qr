// listaBlanca.js — Quien puede usar el puente por WhatsApp.
//
// Regla del puente: SOLO los numeros de config.autorizados (y el dueno)
// pueden registrar y consultar. Si la lista esta vacia o solo tiene el
// ejemplo "57XXXXXXXXXX", NADIE esta autorizado: el puente no atiende a
// nadie por WhatsApp hasta que Alejo escriba el numero real de Uriel.
// Asi no entra nadie mas por error y no se filtra nada.

function digitos(n) {
  return String(n || '').replace(/\D/g, '');
}

// true si un valor es un numero real (sin X de ejemplo)
function esNumeroReal(n) {
  const d = digitos(n);
  return d.length >= 10 && !/X/i.test(String(n));
}

function listaLimpia(config) {
  const lista = (config && config.autorizados) || [];
  return lista.map(digitos).filter((d) => d.length >= 10);
}

// ¿La lista blanca ya tiene al menos un numero real configurado?
function configurada(config) {
  const lista = (config && config.autorizados) || [];
  return lista.some((n) => esNumeroReal(n)) || esNumeroReal(config && config.duenoTelefono);
}

// ¿Este numero puede usar el puente?
function autorizado(numero, config) {
  const n = digitos(numero);
  if (!n) return false;
  const lista = listaLimpia(config).filter((d) => {
    // El ejemplo "57XXXXXXXXXX" queda en "57" al quitar las X: no vale.
    return d.length >= 10;
  });
  if (!lista.length && !esNumeroReal(config && config.duenoTelefono)) return false;
  const dueno = digitos(config && config.duenoTelefono);
  if (dueno && esNumeroReal(config.duenoTelefono) && n === dueno) return true;
  return lista.includes(n);
}

module.exports = { digitos, esNumeroReal, listaLimpia, configurada, autorizado };
