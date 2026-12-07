// store.js — Guarda y lee los datos del agente en archivos JSON.
// Todo vive en la carpeta data/ del proyecto. Sin base de datos externa.
const fs = require('fs');
const path = require('path');

const DATA = path.join(process.env.DATA_DIR || __dirname, 'data');

function leer(nombre, defecto) {
  const ruta = path.join(DATA, nombre);
  try {
    return JSON.parse(fs.readFileSync(ruta, 'utf8'));
  } catch (e) {
    return defecto;
  }
}

function guardar(nombre, datos) {
  const ruta = path.join(DATA, nombre);
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(ruta, JSON.stringify(datos, null, 2), 'utf8');
}

function siguienteId(lista) {
  return lista.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;
}

module.exports = { leer, guardar, siguienteId };
