// probar-login.js — Pruebas del inicio de sesión del panel (PANEL_PASSWORD)
// contra el servidor en marcha, con HTTP real.
//
// Copia la carpeta del puente a /tmp, instala las dependencias ahí,
// arranca el servidor y comprueba: sin clave no entra nadie, con la clave
// buena entra, con la mala no, el logout cierra la sesión, y sin
// PANEL_PASSWORD el panel sigue abierto como antes.
//
// NUNCA toca la carpeta entregable: todo pasa en una copia en /tmp que
// se borra al final (los datos de prueba son ficticios).
//
// Uso: node probar-login.js
// Salida: "Resultado: N pasadas, 0 fallidas." y código 0 si todo pasa.

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { execSync, spawn } = require('child_process');

const ORIGEN = __dirname;
const COPIA = path.join(os.tmpdir(), 'puente-login-test-' + process.pid);
const PUERTO = 3137;
const CLAVE = 'clave-prueba-123';

let pasadas = 0;
let fallidas = 0;

function verificar(nombre, condicion, detalle) {
  if (condicion) {
    pasadas++;
    console.log('  OK  ' + nombre);
  } else {
    fallidas++;
    console.log('  FALLO  ' + nombre + (detalle ? ' — ' + detalle : ''));
  }
}

function pedir(opciones, cuerpo) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PUERTO, ...opciones },
      (res) => {
        let datos = '';
        res.on('data', (c) => { datos += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: datos }));
      }
    );
    req.on('error', reject);
    if (cuerpo) req.write(cuerpo);
    req.end();
  });
}

function sacarCookie(setCookie) {
  const lista = Array.isArray(setCookie) ? setCookie : [setCookie].filter(Boolean);
  for (const c of lista) {
    const m = String(c).match(/sesion_panel=([^;]*)/);
    if (m) return { cruda: c, valor: m[1] };
  }
  return null;
}

async function esperarServidor(intent) {
  for (let i = 0; i < 60; i++) {
    try {
      await pedir({ method: 'GET', path: '/login' });
      return true;
    } catch (e) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

function arrancarServidor(conClave) {
  const env = { ...process.env, PORT: String(PUERTO) };
  if (conClave) env.PANEL_PASSWORD = CLAVE;
  else delete env.PANEL_PASSWORD;
  const log = fs.openSync(path.join(COPIA, 'servidor.log'), 'w');
  const hijo = spawn('node', ['server.js'], { cwd: COPIA, env, stdio: ['ignore', log, log] });
  return { hijo, log };
}

async function pararServidor(hijo) {
  if (!hijo || hijo.exitCode !== null) return;
  hijo.kill('SIGTERM');
  for (let i = 0; i < 20; i++) {
    if (hijo.exitCode !== null) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  try { hijo.kill('SIGKILL'); } catch (e) {}
}

async function main() {
  console.log('Copiando el puente a ' + COPIA);
  fs.cpSync(ORIGEN, COPIA, {
    recursive: true,
    filter: (src) => !src.includes('node_modules') && !/(^|\/)auth$/.test(src),
  });
  console.log('Instalando dependencias en la copia (npm install)...');
  try {
    execSync('npm install --no-audit --no-fund', { cwd: COPIA, timeout: 600000, stdio: 'pipe' });
  } catch (e) {
    console.log('npm install falló. Últimas líneas:');
    console.log(String((e.stdout || '') + (e.stderr || '')).slice(-2000));
    throw new Error('npm install falló en la copia');
  }

  // ---- Con PANEL_PASSWORD ----
  console.log('\nCon PANEL_PASSWORD puesta:');
  let s = arrancarServidor(true);
  try {
    if (!(await esperarServidor())) throw new Error('el servidor no arrancó');
    let r = await pedir({ method: 'GET', path: '/' });
    verificar('GET / sin cookie redirige a /login', r.status === 302 && r.headers.location === '/login', 'status=' + r.status + ' location=' + r.headers.location);
    r = await pedir({ method: 'GET', path: '/index.html' });
    verificar('GET /index.html sin cookie redirige a /login', r.status === 302 && r.headers.location === '/login');
    r = await pedir({ method: 'GET', path: '/api/estado' });
    verificar('GET /api/estado sin cookie da 401', r.status === 401, 'status=' + r.status);
    r = await pedir({ method: 'GET', path: '/api/movimientos' });
    verificar('GET /api/movimientos sin cookie da 401', r.status === 401);
    r = await pedir({ method: 'GET', path: '/baucheres/prueba.jpg' });
    verificar('GET /baucheres/... sin cookie da 401', r.status === 401, 'status=' + r.status);
    r = await pedir({ method: 'POST', path: '/api/chat', headers: { 'Content-Type': 'application/json' } }, JSON.stringify({ mensaje: 'saldo' }));
    verificar('POST /api/chat sin cookie da 401', r.status === 401, 'status=' + r.status);
    r = await pedir({ method: 'GET', path: '/login' });
    verificar('GET /login muestra el formulario', r.status === 200 && r.body.includes('Clave'), 'status=' + r.status);
    r = await pedir(
      { method: 'POST', path: '/login', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      'clave=' + encodeURIComponent('clave-mala')
    );
    verificar('POST /login con clave mala no entra (sin cookie de sesión)', r.status === 200 && r.body.includes('no es correcta') && !sacarCookie(r.headers['set-cookie']), 'status=' + r.status);
    r = await pedir(
      { method: 'POST', path: '/login', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
      'clave=' + encodeURIComponent(CLAVE)
    );
    const cookie = sacarCookie(r.headers['set-cookie']);
    verificar('POST /login con clave buena redirige al panel', r.status === 302 && r.headers.location === '/', 'status=' + r.status + ' location=' + r.headers.location);
    verificar('la clave buena crea cookie httpOnly', !!cookie && /HttpOnly/.test(cookie.cruda) && /SameSite=Lax/.test(cookie.cruda) && cookie.valor.length === 64, 'cookie=' + (cookie ? cookie.cruda.slice(0, 40) + '...' : 'ninguna'));
    const sesion = 'sesion_panel=' + cookie.valor;
    r = await pedir({ method: 'GET', path: '/api/estado', headers: { Cookie: sesion } });
    let estado = {};
    try { estado = JSON.parse(r.body); } catch (e) {}
    verificar('GET /api/estado con cookie da 200', r.status === 200, 'status=' + r.status);
    verificar('el estado dice que el panel está protegido', estado.auth && estado.auth.protegida === true);
    r = await pedir({ method: 'GET', path: '/', headers: { Cookie: sesion } });
    verificar('GET / con cookie abre el panel', r.status === 200 && r.body.includes('Puente WhatsApp'), 'status=' + r.status);
    verificar('el panel trae el botón Salir', r.body.includes('btn-salir'));
    r = await pedir({ method: 'GET', path: '/login', headers: { Cookie: sesion } });
    verificar('GET /login con sesión redirige al panel', r.status === 302 && r.headers.location === '/');
    // Login por JSON también funciona (mismo endpoint).
    r = await pedir(
      { method: 'POST', path: '/login', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({ clave: CLAVE })
    );
    verificar('POST /login por JSON con clave buena también entra', r.status === 302 && !!sacarCookie(r.headers['set-cookie']), 'status=' + r.status);
    r = await pedir({ method: 'GET', path: '/logout', headers: { Cookie: sesion } });
    verificar('GET /logout redirige a /login y borra la cookie', r.status === 302 && r.headers.location === '/login' && String(r.headers['set-cookie'] || '').includes('Max-Age=0'), 'status=' + r.status);
    r = await pedir({ method: 'GET', path: '/api/estado', headers: { Cookie: sesion } });
    verificar('tras el logout, la cookie vieja ya no vale (401)', r.status === 401, 'status=' + r.status);
  } finally {
    await pararServidor(s.hijo);
    try { fs.closeSync(s.log); } catch (e) {}
  }

  // ---- Sin PANEL_PASSWORD: el panel sigue abierto como antes ----
  console.log('\nSin PANEL_PASSWORD (panel abierto como antes):');
  s = arrancarServidor(false);
  try {
    if (!(await esperarServidor())) throw new Error('el servidor no arrancó (sin clave)');
    let r = await pedir({ method: 'GET', path: '/' });
    verificar('GET / abre directo sin login', r.status === 200 && r.body.includes('Puente WhatsApp'), 'status=' + r.status);
    r = await pedir({ method: 'GET', path: '/api/estado' });
    let estado = {};
    try { estado = JSON.parse(r.body); } catch (e) {}
    verificar('GET /api/estado da 200 sin cookie', r.status === 200, 'status=' + r.status);
    verificar('el estado dice que el panel NO está protegido', estado.auth && estado.auth.protegida === false);
    r = await pedir({ method: 'GET', path: '/login' });
    verificar('GET /login sin clave lleva al panel', r.status === 302 && r.headers.location === '/');
  } finally {
    await pararServidor(s.hijo);
    try { fs.closeSync(s.log); } catch (e) {}
  }

  console.log('\nResultado: ' + pasadas + ' pasadas, ' + fallidas + ' fallidas.');
  return fallidas;
}

main()
  .catch((e) => {
    console.error('Error en las pruebas de login:', e.message);
    console.log('\nResultado: ' + pasadas + ' pasadas, ' + (fallidas + 1) + ' fallidas.');
    return fallidas + 1;
  })
  .then((f) => { process.exitCode = f ? 1 : 0; })
  .finally(() => {
    try { fs.rmSync(COPIA, { recursive: true, force: true }); } catch (e) {}
  });
