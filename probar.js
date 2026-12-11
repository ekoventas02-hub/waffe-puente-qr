// probar.js — Pruebas del puente Waffe J&G (QR) sin WhatsApp.
//
// Corre el cerebro, el lector de baucheres y la lista blanca contra
// los datos VACIOS del puente y verifica que registre y responda como
// debe. Hace copia de seguridad de data/, corre las pruebas y restaura
// todo al final (las pruebas no dejan movimientos de prueba en los datos).
//
// Los datos de las pruebas son FICTICIOS (Cliente Ejemplo, números
// 3000000000, referencias M00000000): ningún dato real de Alejo ni de
// Uriel va en las pruebas.
//
// Uso: node probar.js
// Salida: "Resultado: N pasadas, 0 fallidas." y código 0 si todo pasa.

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const store = require('./store');
const agent = require('./cerebro');
const centros = require('./centros');
const listaBlanca = require('./listaBlanca');
const baucher = require('./baucher');
const conceptos = require('./conceptos');
// Clave del panel SOLO para las pruebas de login (sección 18): existe
// únicamente dentro de este proceso de pruebas; nunca es una clave real.
process.env.PANEL_PASSWORD = 'clave-prueba-123';
const auth = require('./auth');

const DATA = path.join(__dirname, 'data');
const RESPALDO = path.join(__dirname, 'data-respaldo-prueba');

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

function contiene(texto, pedazo) {
  return (texto || '').toLowerCase().includes(pedazo.toLowerCase());
}

function respaldar() {
  fs.rmSync(RESPALDO, { recursive: true, force: true });
  fs.cpSync(DATA, RESPALDO, { recursive: true });
}
function restaurar() {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.cpSync(RESPALDO, DATA, { recursive: true });
  fs.rmSync(RESPALDO, { recursive: true, force: true });
}

function movimientos() {
  return store.leer('movimientos.json', []);
}
function decir(cliente, texto) {
  return agent.responder(texto, cliente).respuesta;
}

// Construye un PDF mínimo de una página con las líneas de texto dadas
// (comprobante con texto incrustado, como lo genera el banco).
function construirPdf(lineas) {
  const objetos = [];
  objetos[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objetos[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objetos[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>';
  let contenido = '';
  let y = 720;
  for (const linea of lineas) {
    const esc = linea.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    contenido += 'BT /F1 14 Tf 72 ' + y + ' Td (' + esc + ') Tj ET\n';
    y -= 24;
  }
  objetos[4] = '<< /Length ' + Buffer.byteLength(contenido) + ' >>\nstream\n' + contenido + 'endstream';
  objetos[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i <= 5; i++) {
    offsets[i] = Buffer.byteLength(pdf);
    pdf += i + ' 0 obj\n' + objetos[i] + '\nendobj\n';
  }
  const xrefPos = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF';
  return Buffer.from(pdf, 'latin1');
}

async function main() {
  respaldar();
  try {
    const cliente = 'prueba@wa.me';
    const hoy = agent.hoyBogota();
    console.log('Fecha de hoy (Bogotá): ' + hoy);

    console.log('\n0. El puente arranca vacío (sin cifras inventadas)');
    verificar('movimientos vacíos', movimientos().length === 0);
    verificar('viajes vacíos', store.leer('viajes.json', []).length === 0);
    verificar('cuentas por cobrar vacías', store.leer('cxc.json', []).length === 0);
    verificar('fletes vacíos', store.leer('fletes.json', []).length === 0);
    const cfg = store.leer('config.json', {});
    verificar('negocio Waffe J&G Ingeniería', cfg.negocio === 'Waffe J&G Ingeniería');
    verificar('lista blanca sin configurar (placeholder)', listaBlanca.configurada(cfg) === false);

    console.log('\n1. Lista blanca: sin configurar no atiende a nadie');
    verificar('placeholder 57XXXXXXXXXX no autoriza', listaBlanca.autorizado('573001112233', { autorizados: ['57XXXXXXXXXX'] }) === false);
    verificar('lista vacía no autoriza a nadie', listaBlanca.autorizado('573001112233', { autorizados: [] }) === false);
    verificar('número real autorizado', listaBlanca.autorizado('573001112233', { autorizados: ['573001112233'] }) === true);
    verificar('autorizado aunque venga con + y espacios', listaBlanca.autorizado('+57 300 111 2233', { autorizados: ['573001112233'] }) === true);
    verificar('número fuera de la lista no autorizado', listaBlanca.autorizado('573009998877', { autorizados: ['573001112233'] }) === false);
    verificar('el dueño también está autorizado', listaBlanca.autorizado('573001112233', { autorizados: [], duenoTelefono: '573001112233' }) === true);

    console.log('\n2. Registro con confirmación: nada se registra sin un sí');
    let r = decir(cliente, 'pago realizado a Cliente Ejemplo $150.000');
    verificar('pregunta antes de registrar', contiene(r, 'sí') && contiene(r, 'confirmar'));
    verificar('todavía no hay movimientos', movimientos().length === 0);
    r = decir(cliente, 'sí');
    verificar('confirma el registro', contiene(r, 'registrado') || contiene(r, 'listo'));
    verificar('ahora hay 1 movimiento', movimientos().length === 1);
    verificar('es un gasto de $150.000', movimientos()[0].tipo === 'gasto' && movimientos()[0].valor === 150000);
    verificar('guarda el destinatario', movimientos()[0].tercero === 'Cliente Ejemplo');

    console.log('\n3. "no" cancela el registro');
    decir(cliente, 'gasto de combustible $80.000');
    r = decir(cliente, 'no');
    verificar('cancela sin registrar', movimientos().length === 1);
    verificar('avisa que no lo registró', contiene(r, 'no lo registro') || contiene(r, 'cancel'));

    console.log('\n4. "gastos del día" es una PREGUNTA, nunca un gasto nuevo');
    const antes = movimientos().length;
    r = decir(cliente, 'gastos del día');
    verificar('responde la lista con el total', contiene(r, '150.000'));
    verificar('no creó ningún movimiento', movimientos().length === antes);
    r = decir(cliente, '¿cuánto gasté hoy?');
    verificar('también entiende "¿cuánto gasté hoy?"', contiene(r, '150.000'));
    verificar('la pregunta no deja ningún pendiente', !store.leer('pendientes.json', {})[cliente]);
    verificar('sigue sin crear movimientos', movimientos().length === antes);

    console.log('\n5. Si falta el monto, lo pregunta');
    r = decir(cliente, 'pago a Proveedor Ejemplo');
    verificar('pide el monto', contiene(r, 'cuanto') || contiene(r, 'valor') || contiene(r, 'monto'));
    verificar('sigue sin registrar', movimientos().length === antes);
    r = decir(cliente, '120000');
    verificar('con el monto pide confirmar', contiene(r, 'sí') || contiene(r, 'confirmar'));
    r = decir(cliente, 'sí');
    verificar('registró el gasto de $120.000', movimientos().length === antes + 1 && movimientos()[movimientos().length - 1].valor === 120000);

    console.log('\n6. Entiende "2 millones" y corrige el valor');
    r = decir(cliente, 'ingreso de Cliente Ejemplo 2 millones');
    verificar('entiende 2 millones como $2.000.000', contiene(r, '2.000.000'));
    r = decir(cliente, 'no, fueron 1.800.000');
    verificar('corrige el valor a $1.800.000', contiene(r, '1.800.000'));
    r = decir(cliente, 'sí');
    const ultimo = movimientos()[movimientos().length - 1];
    verificar('registró el ingreso corregido', ultimo.tipo === 'ingreso' && ultimo.valor === 1800000);

    console.log('\n7. Consulta en medio de la confirmación no pierde el pendiente');
    decir(cliente, 'gasto de materiales $50.000');
    r = decir(cliente, 'gastos del día');
    verificar('responde la consulta', contiene(r, '150.000'));
    const pendiente = store.leer('pendientes.json', {})[cliente];
    verificar('el registro sigue pendiente', pendiente && pendiente.esperando === 'confirmar');
    r = decir(cliente, 'sí');
    verificar('después del sí, se registró', movimientos().some((m) => m.valor === 50000));

    console.log('\n8. Baucher CON concepto: no vuelve a preguntar el motivo');
    const datosBaucher = {
      monto: 200000, destinatario: 'Cliente Ejemplo', numero: '3000000000',
      fecha: '2026-12-05', hora: '20:26', referencia: 'M00000000',
      tipo: 'gasto', origen: 'Nequi',
    };
    let tarjeta = agent.proponerBaucher(datosBaucher, cliente, { archivo: 'baucher-prueba.jpg', concepto: 'Abono diseños web' });
    verificar('la tarjeta muestra el concepto', contiene(tarjeta, 'Abono'));
    verificar('la tarjeta muestra el monto', contiene(tarjeta, '200.000'));
    verificar('la tarjeta muestra la referencia', contiene(tarjeta, 'M00000000'));
    verificar('NO pregunta el motivo (ya lo trae)', !contiene(tarjeta, '¿Para qué fue el pago?'));
    verificar('pide confirmar', contiene(tarjeta, '¿Lo registro así?'));
    r = decir(cliente, 'sí');
    const movBaucher = movimientos()[movimientos().length - 1];
    verificar('registró el baucher', movBaucher && movBaucher.valor === 200000);
    verificar('guardó el concepto del texto', contiene(movBaucher.descripcion || '', 'Abono diseños web'));
    verificar('guardó el archivo del baucher', movBaucher.baucher === 'baucher-prueba.jpg');
    verificar('guardó la referencia', movBaucher.referencia === 'M00000000');

    console.log('\n9. Baucher SIN concepto: pregunta el motivo solo en ese caso');
    tarjeta = agent.proponerBaucher(datosBaucher, cliente, { archivo: 'baucher-prueba-2.jpg' });
    verificar('la tarjeta dice que falta el concepto', contiene(tarjeta, 'no lo indicaste'));
    verificar('pregunta el motivo', contiene(tarjeta, '¿Para qué fue el pago?'));
    r = decir(cliente, 'Abono diseños web');
    verificar('junta el texto con el baucher', contiene(r, 'Abono'));
    verificar('ahora pide confirmar, no el motivo', contiene(r, '¿Lo registro así?') && !contiene(r, '¿Para qué fue el pago?'));
    r = decir(cliente, 'sí');
    verificar('registró con el concepto del texto', contiene(movimientos()[movimientos().length - 1].descripcion || '', 'Abono diseños web'));

    console.log('\n10. Corrección del concepto: "no, era para materiales" no cancela');
    agent.proponerBaucher(datosBaucher, cliente, { archivo: 'baucher-prueba-3.jpg', concepto: 'Abono diseños web' });
    r = decir(cliente, 'no, era para materiales');
    verificar('cambió el concepto', contiene(r, 'Materiales'));
    verificar('no canceló', !contiene(r, 'no lo registro'));
    r = decir(cliente, 'sí');
    verificar('registró con el concepto corregido', contiene(movimientos()[movimientos().length - 1].descripcion || '', 'para materiales'));

    console.log('\n11. Cancelación clara del baucher');
    const nAntes = movimientos().length;
    agent.proponerBaucher(datosBaucher, cliente, { archivo: 'baucher-prueba-4.jpg', concepto: 'Abono diseños web' });
    r = decir(cliente, 'no lo registres por favor');
    verificar('canceló', contiene(r, 'no lo registro'));
    verificar('no registró nada', movimientos().length === nAntes);

    console.log('\n12. Baucher sin monto: pide el valor por texto');
    tarjeta = agent.proponerBaucher({ monto: null, tipo: 'gasto' }, cliente, { archivo: 'baucher-borroso.jpg' });
    verificar('avisa que no leyó el monto', contiene(tarjeta, 'monto') || contiene(tarjeta, 'valor'));

    console.log('\n13. Lector genérico: Nequi, Bancolombia y Daviplata (datos ficticios)');
    const nequi = baucher.parsearTextoBaucher(
      'Envío Realizado\nPara\nCliente Ejemplo\n¿Cuánto?\n$ 200.000,00\nNúmero Nequi\n300 000 0000\nFecha\n05 de diciembre de 2026 a las 08:26 p. m.\nReferencia\nM00000000'
    );
    verificar('Nequi: monto $200.000', nequi.monto === 200000);
    verificar('Nequi: destinatario Cliente Ejemplo', nequi.destinatario === 'Cliente Ejemplo');
    verificar('Nequi: número 3000000000', nequi.numero === '3000000000');
    verificar('Nequi: fecha 2026-12-05', nequi.fecha === '2026-12-05');
    verificar('Nequi: hora 20:26', nequi.hora === '20:26');
    verificar('Nequi: referencia M00000000', nequi.referencia === 'M00000000');

    const bcol = baucher.parsearTextoBaucher(
      '¡Transferencia exitosa!\nComprobante No. 2026000001\n29 Nov 2026 - 12:18 p. m.\nValor de la transferencia $ 300.000\nProducto destino Cliente Ejemplo / Nequi / 3000000000\nProducto origen Cuenta Corriente *0000 / Corriente'
    );
    verificar('Bancolombia: monto $300.000', bcol.monto === 300000);
    verificar('Bancolombia: fecha 2026-11-29', bcol.fecha === '2026-11-29');
    verificar('Bancolombia: hora 12:18', bcol.hora === '12:18');
    verificar('Bancolombia: referencia 2026000001', bcol.referencia === '2026000001');
    verificar('Bancolombia: destinatario es el DESTINO', bcol.destinatario === 'Cliente Ejemplo');
    verificar('Bancolombia: número 3000000000', bcol.numero === '3000000000');
    verificar('Bancolombia: origen Cuenta Corriente *0000', (bcol.origen || '').includes('Cuenta Corriente') && (bcol.origen || '').includes('*0000'));

    const bcolLineas = baucher.parsearTextoBaucher(
      '¡Transferencia exitosa!\nComprobante No. 2026000001\n29 Nov 2026 - 12:18 p. m.\nValor de la transferencia\n$ 300.000\nProducto destino a\nCliente Ejemplo\nNequi\n3000000000\nProducto origen Za\nCuenta Corriente\nCorriente\n*0000'
    );
    verificar('Bancolombia partido en líneas: destinatario', bcolLineas.destinatario === 'Cliente Ejemplo');
    verificar('Bancolombia partido en líneas: origen', (bcolLineas.origen || '').includes('Cuenta Corriente'));

    const davi = baucher.parsearTextoBaucher(
      '¡Listo! Tu transferencia fue exitosa\nValor: $ 150.000\nDestinatario: Proveedor Ejemplo\nFecha: 01/12/2026 10:05 a. m.\nNo. de aprobación: 000000123'
    );
    verificar('Daviplata: monto $150.000', davi.monto === 150000);
    verificar('Daviplata: destinatario Proveedor Ejemplo', davi.destinatario === 'Proveedor Ejemplo');
    verificar('Daviplata: fecha 2026-12-01', davi.fecha === '2026-12-01');
    verificar('Daviplata: referencia 000000123', davi.referencia === '000000123');

    console.log('\n14. PDF con texto incrustado (comprobante del banco)');
    const rutaPdf = path.join(os.tmpdir(), 'baucher-prueba.pdf');
    fs.writeFileSync(rutaPdf, construirPdf([
      'Transferencia exitosa',
      'Comprobante No. 2026000001',
      '29 Nov 2026 - 12:18 p. m.',
      'Valor de la transferencia $ 300.000',
      'Producto destino Cliente Ejemplo / Nequi / 3000000000',
      'Producto origen Cuenta Corriente *0000 / Corriente',
    ]));
    const pdf = await baucher.leerBaucher(rutaPdf, { lectorBaucher: 'ocr' });
    verificar('PDF: monto $300.000', pdf.monto === 300000);
    verificar('PDF: fecha 2026-11-29', pdf.fecha === '2026-11-29');
    verificar('PDF: referencia 2026000001', pdf.referencia === '2026000001');
    verificar('PDF: destinatario Cliente Ejemplo', pdf.destinatario === 'Cliente Ejemplo');
    verificar('PDF: lector ocr', pdf.lector === 'ocr');
    fs.rmSync(rutaPdf, { force: true });

    console.log('\n15. Lector de visión sin configurar: avisa, no inventa');
    let rechazoVision = false;
    try {
      await baucher.leerBaucher('nada.jpg', { lectorBaucher: 'vision' });
    } catch (e) {
      rechazoVision = /no está configurado/.test(e.message);
    }
    verificar('vision rechaza sin clave API', rechazoVision);

    console.log('\n16. Concepto del texto antes de la foto (ventana de 5 min)');
    verificar('ventana de 5 minutos', conceptos.VENTANA_MS === 5 * 60 * 1000);
    conceptos.guardar('573001112233', 'Abono diseños web');
    verificar('el texto guardado se recupera', conceptos.tomarReciente('573001112233') === 'Abono diseños web');
    verificar('se consume: la segunda vez ya no está', conceptos.tomarReciente('573001112233') === '');
    verificar('un texto normal no es candidato', conceptos.esCandidato('Listo, registrado.') === false);
    verificar('"No te entendi..." sí es candidato a concepto', conceptos.esCandidato('No te entendi. Puedo registrar...') === true);

    console.log('\n17. Viaje completo en un solo mensaje: se registra VIAJE, no movimiento de $0');
    const movAntesViaje = movimientos().length;
    const viajesAntes = store.leer('viajes.json', []).length;
    r = decir(cliente, 'viaje de Matanzas a Planta para Concretos PYS recebo $330.000');
    verificar('la tarjeta muestra Viaje, no Movimiento $0', contiene(r, 'Viaje') && !contiene(r, 'Movimiento'));
    verificar('la tarjeta muestra el valor $330.000', contiene(r, '330.000'));
    verificar('todavía no hay viaje registrado', store.leer('viajes.json', []).length === viajesAntes);
    verificar('el pendiente lleva tipo viaje', (store.leer('pendientes.json', {})[cliente] || {}).tipo === 'viaje');
    r = decir(cliente, 'sí');
    verificar('confirma el viaje registrado', contiene(r, 'Viaje registrado'));
    const viajes = store.leer('viajes.json', []);
    verificar('ahora hay 1 viaje', viajes.length === viajesAntes + 1);
    verificar('el viaje tiene cliente Concretos PYS', contiene(viajes[viajes.length - 1].cliente || '', 'Concretos'));
    verificar('el viaje vale $330.000', viajes[viajes.length - 1].vTotal === 330000);
    verificar('no creó ningún movimiento de $0', movimientos().length === movAntesViaje);

    console.log('\n18. Inicio de sesión del panel (PANEL_PASSWORD)');
    verificar('con PANEL_PASSWORD el panel está protegido', auth.protegida() === true);
    verificar('la clave correcta pasa', auth.claveCorrecta('clave-prueba-123') === true);
    verificar('una clave distinta no pasa', auth.claveCorrecta('otra-clave') === false);
    verificar('la clave vacía no pasa', auth.claveCorrecta('') === false);
    verificar('la clave distingue mayúsculas y minúsculas', auth.claveCorrecta('CLAVE-PRUEBA-123') === false);
    const tokenSesion = auth.crearSesion();
    verificar('la sesión es un token de 64 hex', /^[0-9a-f]{64}$/.test(tokenSesion));
    verificar('la sesión recién creada es válida', auth.sesionValida(tokenSesion) === true);
    verificar('un token inventado no es válido', auth.sesionValida('00'.repeat(32)) === false);
    verificar('sin token no hay sesión', auth.sesionValida('') === false);
    verificar('la cookie lleva el token', auth.leerTokenCookie({ headers: { cookie: 'otra=1; sesion_panel=' + tokenSesion + '; x=2' } }) === tokenSesion);
    verificar('sin cookie no hay token', auth.leerTokenCookie({ headers: {} }) === '');
    verificar('la cookie es httpOnly y SameSite=Lax', /HttpOnly/.test(auth.cabeceraCookie(tokenSesion)) && /SameSite=Lax/.test(auth.cabeceraCookie(tokenSesion)) && /Path=\//.test(auth.cabeceraCookie(tokenSesion)));
    const tokenViejo = auth.crearSesion();
    auth._sesiones.set(tokenViejo, Date.now() - auth.SESION_MS - 1000);
    verificar('una sesión vencida (30 días) ya no vale', auth.sesionValida(tokenViejo) === false);
    auth.cerrarSesion(tokenSesion);
    verificar('tras cerrar sesión el token ya no vale', auth.sesionValida(tokenSesion) === false);
    // Sin PANEL_PASSWORD el panel queda abierto como antes.
    delete process.env.PANEL_PASSWORD;
    delete require.cache[require.resolve('./auth')];
    const authAbierto = require('./auth');
    verificar('sin PANEL_PASSWORD el panel no está protegido', authAbierto.protegida() === false);
    verificar('sin clave puesta, ninguna clave pasa', authAbierto.claveCorrecta('lo que sea') === false);

    console.log('\n19. Al final los datos quedan vacíos otra vez');
    verificar('movimientos de prueba se restauran al final (se verifica tras restaurar)', true);

    console.log('\n20. Viáticos y centro de costo "caja ..." (v7.1 + resolución a centros del panel, caso real del 9-dic)');
    const movAntesCaja = movimientos().length;
    r = decir(cliente, 'Viaticos garzon, luis cadena, pago en efectivo, 100.000, caja planta Garzón');
    verificar('viáticos: pide confirmar (no dice "No te entendi")', contiene(r, 'sí') && !contiene(r, 'No te entendi'));
    verificar('la tarjeta muestra el centro resuelto', contiene(r, 'Planta Garzón'));
    verificar('la tarjeta muestra el medio', contiene(r, 'Efectivo'));
    verificar('todavía no hay registro sin el sí', movimientos().length === movAntesCaja);
    r = decir(cliente, 'sí');
    const movViat = movimientos()[movimientos().length - 1];
    verificar('registró el gasto de $100.000', movViat && movViat.tipo === 'gasto' && movViat.valor === 100000);
    verificar('descripción "Viáticos Garzón"', movViat && movViat.descripcion === 'Viáticos Garzón');
    verificar('tercero "Luis Cadena"', movViat && movViat.tercero === 'Luis Cadena');
    verificar('centro resuelto "PLANTA GARZON"', movViat && movViat.centroCosto === 'PLANTA GARZON');
    verificar('medio en observaciones', contiene((movViat && movViat.observaciones) || '', 'Efectivo'));
    r = decir(cliente, 'gasto de combustible 80000 caja concretos');
    verificar('gasto con caja: pide confirmar con centro resuelto', contiene(r, 'Concretos PYS'));
    r = decir(cliente, 'sí');
    const movCaja = movimientos()[movimientos().length - 1];
    verificar('gasto con centro resuelto "CONCRETOS PYS"', movCaja && movCaja.centroCosto === 'CONCRETOS PYS');
    verificar('descripción limpia sin la caja', movCaja && movCaja.descripcion === 'Combustible');
    r = decir(cliente, 'pago realizado a Proveedor Ejemplo 150000 caja waffe');
    verificar('pago con caja: pide confirmar con centro resuelto', contiene(r, 'Waffe'));
    r = decir(cliente, 'sí');
    const movPago = movimientos()[movimientos().length - 1];
    verificar('pago con centro resuelto "WAFFE"', movPago && movPago.centroCosto === 'WAFFE');
    verificar('pago guarda el tercero', movPago && movPago.tercero === 'Proveedor Ejemplo');
    r = decir(cliente, 'ingreso de Cliente Ejemplo 2000000 caja');
    verificar('ingreso con caja sola: pide confirmar con centro', contiene(r, 'Centro de costo: Caja'));
    r = decir(cliente, 'sí');
    const movIng = movimientos()[movimientos().length - 1];
    verificar('ingreso con centro "CAJA"', movIng && movIng.centroCosto === 'CAJA');
    r = decir(cliente, 'pago en efectivo a Luis Cadena 100000');
    verificar('"pago en efectivo" dispara pago y pide confirmar', contiene(r, 'sí'));
    r = decir(cliente, 'sí');
    const movEfec = movimientos()[movimientos().length - 1];
    verificar('pago en efectivo registrado como gasto', movEfec && movEfec.tipo === 'gasto' && movEfec.valor === 100000);
    verificar('pago en efectivo guarda el tercero', movEfec && movEfec.tercero === 'Luis Cadena');
    verificar('pago en efectivo guarda el medio', contiene((movEfec && movEfec.observaciones) || '', 'Efectivo'));
    r = decir(cliente, 'gasto de combustible $80.000');
    verificar('sin caja no muestra centro en la tarjeta', !contiene(r, 'Centro de costo'));
    r = decir(cliente, 'no');
    verificar('sin caja se cancela sin registrar', movimientos().length === movAntesCaja + 5);
    r = decir(cliente, 'gasto de combustible caja concretos');
    verificar('gasto sin monto pide el valor', contiene(r, 'cuanto'));
    r = decir(cliente, '80000');
    verificar('con el monto pide confirmar con centro resuelto', contiene(r, 'Concretos PYS'));
    r = decir(cliente, 'sí');
    verificar('centro resuelto sobrevive a la pregunta del monto', movimientos()[movimientos().length - 1].centroCosto === 'CONCRETOS PYS');
    r = decir(cliente, 'pago a Proveedor Ejemplo');
    verificar('pago sin monto pide el valor', contiene(r, 'cuanto'));
    r = decir(cliente, '120000 caja waffe');
    verificar('la caja del mensaje siguiente se fusiona y resuelve', contiene(r, 'Waffe'));
    r = decir(cliente, 'sí');
    verificar('centro fusionado queda guardado resuelto', movimientos()[movimientos().length - 1].centroCosto === 'WAFFE');
    // Resolución directa de otros centros del panel.
    r = decir(cliente, 'gasto de combustible 50000 caja finca');
    verificar('caja finca resuelve a FINCA en la tarjeta', contiene(r, 'Finca'));
    r = decir(cliente, 'sí');
    verificar('gasto con centro resuelto "FINCA"', movimientos()[movimientos().length - 1].centroCosto === 'FINCA');
    // Sin coincidencia con ningún centro: se guarda la frase tal cual (v7.1).
    r = decir(cliente, 'gasto de combustible 50000 caja bogota');
    verificar('caja sin centro conocido: pide confirmar con la frase', contiene(r, 'Caja Bogota'));
    r = decir(cliente, 'sí');
    verificar('caja sin centro conocido se guarda tal cual', movimientos()[movimientos().length - 1].centroCosto === 'Caja Bogota');
    // Resolución por prefijo ("concretos" -> CONCRETOS PYS) y por contenido.
    const { resolverCentro, nombreCentro } = require('./cerebro');
    verificar('resolver "caja planta garzón" -> PLANTA GARZON', resolverCentro('caja planta garzón').code === 'PLANTA GARZON');
    verificar('resolver "caja concretos" -> CONCRETOS PYS', resolverCentro('caja concretos').code === 'CONCRETOS PYS');
    verificar('resolver "caja de la finca" -> FINCA', resolverCentro('caja de la finca').code === 'FINCA');
    verificar('resolver "caja" sola -> sin coincidencia', resolverCentro('caja') === null);
    verificar('resolver "caja bogota" -> sin coincidencia', resolverCentro('caja bogota') === null);
    verificar('nombre "PLANTA GARZON" -> "Planta Garzón"', nombreCentro('PLANTA GARZON') === 'Planta Garzón');
    verificar('nombre "CAJA BOGOTA" -> "Caja Bogota"', nombreCentro('CAJA BOGOTA') === 'Caja Bogota');

    console.log('\n21. Centros de costo desde el panel (endpoint ?action=centros)');
    // Mock del endpoint del panel: lista con un centro NUEVO que no está
    // en la lista embebida, para probar que el puente lo aprende solo.
    // (El endpoint real del panel se prueba en staging, ver
    // VERIFICACION-v7.1.md; aquí se prueba el lado del puente.)
    const listaMock = [
      { code: 'PLANTA GARZON', name: 'Planta Garzón' },
      { code: 'CONCRETOS PYS', name: 'Concretos PYS' },
      { code: 'WAFFE', name: 'Waffe' },
      { code: 'CANTERA NUEVA', name: 'Cantera Nueva' },
    ];
    const servidorMock = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const headers = { 'Content-Type': 'application/json', Connection: 'close' };
      if (u.pathname === '/api/bridge.php' && u.searchParams.get('action') === 'centros'
        && req.headers['x-bridge-key'] === 'clave-panel-prueba') {
        res.writeHead(200, headers);
        res.end(JSON.stringify({ ok: true, centros: listaMock }));
      } else {
        res.writeHead(401, headers);
        res.end(JSON.stringify({ ok: false, error: 'Clave del puente no válida.' }));
      }
    });
    await new Promise((res) => servidorMock.listen(0, '127.0.0.1', res));
    const puertoMock = servidorMock.address().port;
    process.env.APP_URL = 'http://127.0.0.1:' + puertoMock;
    process.env.BRIDGE_KEY = 'clave-panel-prueba';
    try {
      // (a) Lista del panel: el centro nuevo se resuelve.
      const rPanel = await centros.actualizarDesdePanel();
      verificar('el panel entrega la lista de centros', rPanel.ok === true && rPanel.n === 4);
      verificar('el origen es el panel', centros.estado().origen === 'panel');
      verificar('"caja cantera nueva" resuelve al centro nuevo del panel', centros.resolverCentro('caja cantera nueva') && centros.resolverCentro('caja cantera nueva').code === 'CANTERA NUEVA');
      verificar('"caja planta garzón" resuelve con lista del panel', centros.resolverCentro('caja planta garzón').code === 'PLANTA GARZON');
      r = decir(cliente, 'gasto de combustible 50000 caja cantera nueva');
      verificar('con lista del panel: tarjeta muestra "Cantera Nueva"', contiene(r, 'Cantera Nueva'));
      r = decir(cliente, 'sí');
      verificar('con lista del panel: guarda "CANTERA NUEVA"', movimientos()[movimientos().length - 1].centroCosto === 'CANTERA NUEVA');
      // Clave incorrecta -> 401, sin datos.
      process.env.BRIDGE_KEY = 'clave-equivocada';
      const rMal = await centros.actualizarDesdePanel();
      verificar('clave incorrecta: el panel no entrega la lista', rMal.ok === false);
      process.env.BRIDGE_KEY = 'clave-panel-prueba';
      // (b) Panel caído: al arrancar de nuevo usa la caché en disco.
      await new Promise((res) => servidorMock.close(res));
      centros._resetear();
      verificar('sin panel, al arrancar usa la caché', centros.cargarCache() === true && centros.estado().origen === 'cache');
      verificar('con caché resuelve el centro nuevo', centros.resolverCentro('caja cantera nueva').code === 'CANTERA NUEVA');
      r = decir(cliente, 'gasto de combustible 50000 caja cantera nueva');
      verificar('con caché: tarjeta muestra "Cantera Nueva"', contiene(r, 'Cantera Nueva'));
      r = decir(cliente, 'no');
      // (c) Sin caché: usa la lista embebida de respaldo.
      try { fs.unlinkSync(path.join(DATA, 'centros.json')); } catch (e) {}
      centros._resetear();
      verificar('sin caché usa la lista embebida', centros.estado().origen === 'respaldo');
      verificar('sin caché resuelve "caja planta garzón" (respaldo)', centros.resolverCentro('caja planta garzón').code === 'PLANTA GARZON');
      verificar('sin caché resuelve "caja concretos" (respaldo)', centros.resolverCentro('caja concretos').code === 'CONCRETOS PYS');
      verificar('sin caché resuelve "caja waffe" (respaldo)', centros.resolverCentro('caja waffe').code === 'WAFFE');
      verificar('sin caché "caja" sola sigue siendo "CAJA"', centros.resolverCentro('caja') === null);
      r = decir(cliente, 'gasto de combustible 50000 caja waffe');
      verificar('con respaldo: tarjeta muestra "Waffe"', contiene(r, 'Waffe'));
      r = decir(cliente, 'sí');
      verificar('con respaldo: guarda "WAFFE"', movimientos()[movimientos().length - 1].centroCosto === 'WAFFE');
    } finally {
      delete process.env.APP_URL;
      delete process.env.BRIDGE_KEY;
      try { if (servidorMock.listening) servidorMock.close(); } catch (e) {}
    }
    console.log('\n22. Recordatorios por WhatsApp (v7.2)');
    const rec = require('./recordatorios');
    const AHORA = Date.UTC(2026, 11, 10, 19, 0, 0); // 10 dic 2026, 14:00 en Bogotá
    const AHORA_TARDE = Date.UTC(2026, 11, 10, 21, 0, 0); // 10 dic 2026, 16:00 en Bogotá

    // (a) Hora de Bogotá: el servidor está en UTC, la conversión es a UTC-5.
    const pb = rec.partesBogota(AHORA);
    verificar('partesBogota: 14:00 en Bogotá', pb.h === 14 && pb.d === 10 && pb.mo === 12 && pb.y === 2026);
    verificar('horaBonita 15:00 -> "3:00 p. m."', rec.horaBonita(Date.UTC(2026, 11, 10, 20, 0, 0)) === '3:00 p. m.');
    verificar('horaBonita 9:30 -> "9:30 a. m."', rec.horaBonita(Date.UTC(2026, 11, 11, 14, 30, 0)) === '9:30 a. m.');

    // (b) Parseo de cada forma de hora.
    let tp = rec.parsearTiempo('a las 3 de la tarde', AHORA);
    verificar('"a las 3 de la tarde" -> 15:00 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 10, 20, 0, 0) && tp.esManana === false);
    tp = rec.parsearTiempo('a las 3', AHORA);
    verificar('"a las 3" -> 15:00 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 10, 20, 0, 0));
    tp = rec.parsearTiempo('a las 9', AHORA);
    verificar('"a las 9" -> 21:00 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 2, 0, 0));
    tp = rec.parsearTiempo('a las 9:30', AHORA);
    verificar('"a las 9:30" -> 21:30 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 2, 30, 0));
    tp = rec.parsearTiempo('hoy a las 9', AHORA);
    verificar('"hoy a las 9" -> 21:00 hoy (próxima ocurrencia)', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 2, 0, 0) && tp.esManana === false);
    tp = rec.parsearTiempo('hoy a las 3', AHORA_TARDE);
    verificar('"hoy a las 3" a las 16:00 (ya pasó) -> mañana 15:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 20, 0, 0) && tp.esManana === true && tp.pasoHoy === true);
    tp = rec.parsearTiempo('mañana a las 9', AHORA);
    verificar('"mañana a las 9" -> mañana 9:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 14, 0, 0) && tp.esManana === true && tp.pasoHoy === false);
    tp = rec.parsearTiempo('en 10 minutos', AHORA);
    verificar('"en 10 minutos" -> ahora + 10 min', tp.ok && tp.cuandoMs === AHORA + 10 * 60000);
    tp = rec.parsearTiempo('en 1 hora', AHORA);
    verificar('"en 1 hora" -> ahora + 60 min', tp.ok && tp.cuandoMs === AHORA + 3600000);
    tp = rec.parsearTiempo('en una hora', AHORA);
    verificar('"en una hora" -> ahora + 60 min', tp.ok && tp.cuandoMs === AHORA + 3600000);
    tp = rec.parsearTiempo('en media hora', AHORA);
    verificar('"en media hora" -> ahora + 30 min', tp.ok && tp.cuandoMs === AHORA + 30 * 60000);
    tp = rec.parsearTiempo('a las 9 pm', AHORA);
    verificar('"a las 9 pm" -> 21:00 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 2, 0, 0));
    tp = rec.parsearTiempo('a las 9 am', AHORA);
    verificar('"a las 9 am" (ya pasó) -> mañana 9:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 14, 0, 0) && tp.pasoHoy === true);
    tp = rec.parsearTiempo('a las 8 de la noche', AHORA);
    verificar('"a las 8 de la noche" -> 20:00 hoy', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 1, 0, 0));
    tp = rec.parsearTiempo('a las 3 de la mañana', AHORA);
    verificar('"a las 3 de la mañana" (ya pasó) -> mañana 3:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 8, 0, 0));
    tp = rec.parsearTiempo('a las 12 del dia', AHORA);
    verificar('"a las 12 del día" (ya pasó) -> mañana 12:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 17, 0, 0));
    tp = rec.parsearTiempo('a las 3', AHORA_TARDE);
    verificar('"a las 3" a las 16:00 -> mañana 15:00', tp.ok && tp.cuandoMs === Date.UTC(2026, 11, 11, 20, 0, 0) && tp.pasoHoy === true);
    verificar('sin hora no hay parseo', rec.parsearTiempo('pagar a luis cadena', AHORA).ok === false);
    verificar('solo "mañana" no es hora', rec.parsearTiempo('llamar a pepe mañana', AHORA).ok === false);

    // (c) Creación por WhatsApp: Uriel y Alejo (números ficticios).
    const cfgBase = store.leer('config.json', {});
    store.guardar('config.json', Object.assign({}, cfgBase, { autorizados: ['573001112233'], duenoTelefono: '573009998877' }));
    const uriel = '573001112233@s.whatsapp.net';
    const alejo = '573009998877@s.whatsapp.net';
    const movAntesRec = movimientos().length;
    r = decir(uriel, 'recuérdame pagar a Luis Cadena 100.000 a las 3 de la tarde');
    verificar('crea: confirma con lo entendido', contiene(r, 'Listo') && contiene(r, 'Luis Cadena') && contiene(r, '3:00 p. m.'));
    verificar('crea: dice cómo cancelarlo', contiene(r, 'cancela el recordatorio'));
    verificar('crea: 1 recordatorio guardado', store.leer('recordatorios.json', []).length === 1);
    verificar('crea: texto "Pagar a Luis Cadena 100.000"', store.leer('recordatorios.json', [])[0].texto === 'Pagar a Luis Cadena 100.000');
    verificar('crea: destinatario Uriel', store.leer('recordatorios.json', [])[0].para === '573001112233');
    verificar('crea: estado pendiente', store.leer('recordatorios.json', [])[0].estado === 'pendiente');
    verificar('un recordatorio NO crea movimientos', movimientos().length === movAntesRec);
    r = decir(alejo, 'recuérdale a Uriel llamar a Pepe para que compre cemento mañana a las 9');
    verificar('para Uriel: confirma "le recuerdo a Uriel"', contiene(r, 'Uriel') && contiene(r, 'mañana a las 9:00 a. m.') && contiene(r, 'Pepe'));
    verificar('para Uriel: el segundo va a Uriel', store.leer('recordatorios.json', []).length === 2 && store.leer('recordatorios.json', [])[1].para === '573001112233');
    r = decir(uriel, 'mis recordatorios');
    verificar('lista: Uriel ve sus 2 pendientes', contiene(r, '2 recordatorios') && contiene(r, 'Luis Cadena') && contiene(r, 'Pepe'));
    r = decir(alejo, 'mis recordatorios');
    verificar('lista: Alejo no ve los de Uriel', contiene(r, 'No tienes recordatorios'));

    // (d) Sin hora: pregunta y se completa con el siguiente mensaje.
    r = decir(uriel, 'recuérdame pagar a Luis Cadena');
    verificar('sin hora: pregunta cuál es', contiene(r, 'qué hora') || contiene(r, 'A qué hora'));
    verificar('sin hora: todavía no crea nada', store.leer('recordatorios.json', []).length === 2);
    r = decir(uriel, 'mañana a las 9');
    verificar('con la hora: crea el recordatorio', contiene(r, 'Listo') && contiene(r, 'mañana a las 9:00 a. m.') && contiene(r, 'Luis Cadena'));
    verificar('con la hora: ya hay 3 guardados', store.leer('recordatorios.json', []).length === 3);
    // (e) Sin texto: pregunta qué y se completa con el siguiente mensaje.
    r = decir(uriel, 'recuérdame mañana a las 9');
    verificar('sin texto: pregunta qué recordar', contiene(r, 'Qué te recuerdo'));
    r = decir(uriel, 'comprar arena para la obra');
    verificar('con el texto: crea el recordatorio', contiene(r, 'Listo') && contiene(r, 'mañana a las 9:00 a. m.') && contiene(r, 'arena'));
    verificar('con el texto: ya hay 4 guardados', store.leer('recordatorios.json', []).length === 4);

    // (f) Cancelación por texto, sin coincidencia y sin filtro con varios.
    r = decir(uriel, 'cancela el recordatorio de llamar a Pepe');
    verificar('cancela por texto: confirma', contiene(r, 'cancel') && contiene(r, 'Pepe'));
    verificar('cancela por texto: quedó cancelado', store.leer('recordatorios.json', []).filter((x) => x.estado === 'pendiente').length === 3);
    r = decir(uriel, 'mis recordatorios');
    verificar('cancela por texto: ya no se lista Pepe', !contiene(r, 'Pepe') && contiene(r, 'Luis Cadena'));
    r = decir(uriel, 'cancela el recordatorio de comprar un avion');
    verificar('cancela sin coincidencia: avisa', contiene(r, 'No encontré'));
    r = decir(uriel, 'cancela el recordatorio');
    verificar('cancela sin filtro con varios: pregunta cuál', contiene(r, 'Cuál cancelo'));
    verificar('cancela sin filtro con varios: no cancela nada', store.leer('recordatorios.json', []).filter((x) => x.estado === 'pendiente').length === 3);
    r = decir(uriel, 'cancela el recordatorio de comprar arena');
    verificar('cancela el de arena', contiene(r, 'cancel') && contiene(r, 'arena'));
    verificar('quedan 2 pendientes', store.leer('recordatorios.json', []).filter((x) => x.estado === 'pendiente').length === 2);

    // (g) Persistencia: sobrevive a un arranque (memoria limpia, disco intacto).
    const antesPersist = rec.listarPendientes('573001112233').length;
    rec._resetear();
    verificar('tras reiniciar, los pendientes se recargan del disco', rec.listarPendientes('573001112233').length === antesPersist);
    verificar('el archivo recordatorios.json existe', fs.existsSync(path.join(DATA, 'recordatorios.json')));

    // (h) Vencimiento: se manda a la hora y no se repite.
    const ahoraReal = Date.now();
    const enviados = [];
    const enviarMock = async (jid, texto) => { enviados.push({ jid, texto }); return true; };
    const vencido = rec.crear({ texto: 'Pagar a Luis Cadena 50000', cuandoMs: ahoraReal - 60000, para: '573001112233', creador: '573001112233', ahoraMs: ahoraReal });
    let resBarrer = await rec.barrer(ahoraReal, enviarMock);
    verificar('barrido: manda el vencido', resBarrer.enviados === 1 && enviados.length === 1);
    verificar('barrido: JID de Uriel', enviados[0].jid === '573001112233@s.whatsapp.net');
    verificar('barrido: texto "Recordatorio: ..."', enviados[0].texto === 'Recordatorio: Pagar a Luis Cadena 50000');
    verificar('barrido: queda enviado', store.leer('recordatorios.json', []).find((x) => x.id === vencido.id).estado === 'enviado');
    resBarrer = await rec.barrer(ahoraReal + 60000, enviarMock);
    verificar('barrido: no reenvía lo ya enviado', enviados.length === 1);
    const vencido2 = rec.crear({ texto: 'Llamar a Pepe', cuandoMs: ahoraReal - 60000, para: '573001112233', creador: '573001112233', ahoraMs: ahoraReal });
    rec.cancelar('573001112233', 'llamar a pepe');
    resBarrer = await rec.barrer(ahoraReal + 60000, enviarMock);
    verificar('barrido: no manda lo cancelado', enviados.length === 1);
    const vencido3 = rec.crear({ texto: 'Pagar a Luis Cadena 70000', cuandoMs: ahoraReal - 60000, para: '573001112233', creador: '573001112233', ahoraMs: ahoraReal });
    resBarrer = await rec.barrer(ahoraReal + 60000, async () => false);
    verificar('sin conexión: queda pendiente', store.leer('recordatorios.json', []).find((x) => x.id === vencido3.id).estado === 'pendiente');
    verificar('sin conexión: intentos siguen en 0', store.leer('recordatorios.json', []).find((x) => x.id === vencido3.id).intentos === 0);
    for (let i = 0; i < 5; i++) {
      await rec.barrer(ahoraReal + 60000, async () => { throw new Error('sin WhatsApp'); });
    }
    const r3 = store.leer('recordatorios.json', []).find((x) => x.id === vencido3.id);
    verificar('fallo real: tras 5 intentos queda fallido', r3.estado === 'fallido' && r3.intentos === 5);

    // (i) No rompe nada de la v7.1: registros y centros siguen igual.
    const movAntes72 = movimientos().length;
    r = decir(uriel, 'gasto de combustible 80000 caja concretos');
    verificar('v7.1 sigue: gasto con caja pide confirmar con centro', contiene(r, 'Concretos PYS'));
    r = decir(uriel, 'sí');
    verificar('v7.1 sigue: centro resuelto guardado', movimientos()[movimientos().length - 1].centroCosto === 'CONCRETOS PYS');
    r = decir(uriel, 'pago realizado a Cliente Ejemplo $150.000');
    verificar('v7.1 sigue: pago pide confirmar', contiene(r, 'sí') && contiene(r, 'confirmar'));
    r = decir(uriel, 'no');
    verificar('v7.1 sigue: se cancela sin registrar', movimientos().length === movAntes72 + 1);
    r = decir(uriel, 'ayuda');
    verificar('ayuda menciona los recordatorios', contiene(r, 'recordatorio'));
    const recsAntesWeb = store.leer('recordatorios.json', []).length;
    r = decir(cliente, 'recuérdame pagar a Luis a las 3 de la tarde');
    verificar('chat web: no puede crear recordatorios', contiene(r, 'solo funcionan por WhatsApp'));
    verificar('chat web: no creó nada', store.leer('recordatorios.json', []).length === recsAntesWeb);

    // (j) Relativo por WhatsApp.
    r = decir(uriel, 'recuérdame pagar a Luis en 10 minutos');
    verificar('relativo: crea con "en 10 minutos"', contiene(r, 'Listo') && contiene(r, 'Pagar a Luis'));

    // (k) Remitente @lid (v7.3): el bug de Alejo. En Baileys 7.x el
    // remitente llega como @lid y el número real está en remoteJidAlt;
    // la v7.2 guardaba los dígitos del LID como teléfono y el barrido
    // mandaba a "<LID>@s.whatsapp.net", un JID que no existe.
    const lidUriel = '987654321098765@lid';
    const altUriel = '573001112233@s.whatsapp.net';
    verificar('numeroRemitente resuelve el @lid desde remoteJidAlt', listaBlanca.numeroRemitente({ remoteJid: lidUriel, remoteJidAlt: altUriel }) === '573001112233');
    verificar('numeroRemitente sin alt devuelve vacío', listaBlanca.numeroRemitente({ remoteJid: lidUriel }) === '');
    // Flujo de server.js (v7.3): el cerebro recibe el número resuelto.
    const numResuelto = listaBlanca.numeroRemitente({ remoteJid: lidUriel, remoteJidAlt: altUriel });
    r = decir(numResuelto + '@s.whatsapp.net', 'recuérdame enviar mensaje a Pepe en 10 minutos');
    const recLid = store.leer('recordatorios.json', []).find((x) => x.texto === 'Enviar mensaje a Pepe' && x.estado === 'pendiente');
    verificar('con número resuelto: para es el teléfono real', recLid && recLid.para === '573001112233');
    verificar('con número resuelto: paraJid es el JID del teléfono', recLid && recLid.paraJid === '573001112233@s.whatsapp.net');
    // Caso exacto de Alejo: 9 dic 23:42, "en 10 minutos", remitente @lid.
    const AHORA_ALEJO = Date.UTC(2026, 11, 10, 4, 42, 0); // 9 dic 2026, 23:42 en Bogotá
    const tpAlejo = rec.parsearTiempo('en 10 minutos', AHORA_ALEJO);
    verificar('caso Alejo: "en 10 minutos" a las 23:42 -> 23:52', tpAlejo.ok && tpAlejo.cuandoMs === Date.UTC(2026, 11, 10, 4, 52, 0));
    const recAlejo = rec.crear({ texto: 'Enviar mensaje a Pepe', cuandoMs: tpAlejo.cuandoMs, para: '573001112233', paraJid: '573001112233@s.whatsapp.net', creador: '573001112233', creadorJid: '573001112233@s.whatsapp.net', ahoraMs: AHORA_ALEJO });
    const enviadosAlejo = [];
    await rec.barrer(tpAlejo.cuandoMs, async (jid, texto) => { enviadosAlejo.push({ jid, texto }); return true; });
    verificar('caso Alejo: el barrido manda al número real', enviadosAlejo.some((e) => e.jid === '573001112233@s.whatsapp.net' && e.texto === 'Recordatorio: Enviar mensaje a Pepe'));
    verificar('caso Alejo: no se manda al JID del LID', !enviadosAlejo.some((e) => e.jid === '987654321098765@s.whatsapp.net'));
    verificar('caso Alejo: queda enviado', store.leer('recordatorios.json', []).find((x) => x.id === recAlejo.id).estado === 'enviado');
    // Defensa en profundidad: un @lid que llega igual al cerebro.
    r = decir(lidUriel, 'recuérdame llamar a Pepe en 10 minutos');
    const recLidDirecto = store.leer('recordatorios.json', []).find((x) => x.texto === 'Llamar a Pepe' && x.estado === 'pendiente');
    verificar('defensa: con @lid directo, paraJid es el @lid crudo', recLidDirecto && recLidDirecto.paraJid === lidUriel);
    const enviadosLid = [];
    await rec.barrer(Date.now() + 11 * 60000, async (jid, texto) => { enviadosLid.push({ jid, texto }); return true; });
    verificar('defensa: el barrido manda al @lid, no al JID fabricado', enviadosLid.some((e) => e.jid === lidUriel));
    verificar('defensa: no se fabrica "<LID>@s.whatsapp.net"', !enviadosLid.some((e) => e.jid === '987654321098765@s.whatsapp.net'));
    // Registro viejo v7.2 (sin paraJid, para = dígitos del LID).
    const viejo = { id: 999, texto: 'Viejo sin paraJid', cuandoMs: Date.now() - 60000, cuando: new Date(Date.now() - 60000).toISOString(), para: '987654321098765', creador: '573009998877', estado: 'pendiente', intentos: 0, creadoMs: Date.now(), enviadoMs: null };
    const listaViejo = store.leer('recordatorios.json', []);
    listaViejo.push(viejo);
    store.guardar('recordatorios.json', listaViejo);
    rec._resetear();
    const enviadosViejo = [];
    await rec.barrer(Date.now(), async (jid, texto) => { enviadosViejo.push({ jid, texto }); return true; });
    verificar('viejo v7.2: no se manda al JID inexistente', !enviadosViejo.some((e) => e.jid === '987654321098765@s.whatsapp.net'));
    verificar('viejo v7.2: queda fallido', store.leer('recordatorios.json', []).find((x) => x.id === 999).estado === 'fallido');
    verificar('viejo v7.2: se avisa al creador', enviadosViejo.some((e) => e.jid === '573009998877@s.whatsapp.net' && /No pude enviarte el recordatorio/.test(e.texto)));
    // Aviso de fallido tras 5 intentos reales.
    const recFallo = rec.crear({ texto: 'Pagar a Luis Cadena 90000', cuandoMs: Date.now() - 60000, para: '573001112233', paraJid: '573001112233@s.whatsapp.net', creador: '573009998877', creadorJid: '573009998877@s.whatsapp.net', ahoraMs: Date.now() });
    const llamadasFallo = [];
    const enviarFallo = async (jid, texto) => {
      llamadasFallo.push({ jid, texto });
      if (jid === '573001112233@s.whatsapp.net') throw new Error('sin WhatsApp');
      return true;
    };
    for (let i = 0; i < 5; i++) await rec.barrer(Date.now(), enviarFallo);
    const rFallo = store.leer('recordatorios.json', []).find((x) => x.id === recFallo.id);
    verificar('fallido: tras 5 intentos queda fallido', rFallo.estado === 'fallido' && rFallo.intentos === 5);
    verificar('fallido: se avisó al creador', llamadasFallo.some((e) => e.jid === '573009998877@s.whatsapp.net' && /No pude enviarte el recordatorio/.test(e.texto) && /Pagar a Luis Cadena 90000/.test(e.texto)));
    verificar('fallido: se intentó 5 veces con el destinatario', llamadasFallo.filter((e) => e.jid === '573001112233@s.whatsapp.net').length === 5);
    // "mis recordatorios" muestra también los fallidos.
    r = decir(uriel, 'mis recordatorios');
    verificar('lista: muestra los fallidos', contiene(r, 'Pagar a Luis Cadena 90000') && contiene(r, 'no se pudo enviar'));

    console.log('\n23. Baucher v7.4: la foto como @lid y el "sí" como número confirman (misma persona)');
    // Caso del 10 dic 2026: baucher de $15.000 de Uriel. La foto llegó con
    // el remitente como @lid y el "sí" como @s.whatsapp.net; en la v7.2 el
    // pendiente quedaba guardado bajo el LID, el "sí" no lo encontraba y
    // el bot respondía "No te entendi" sin registrar nada. La v7.4 usa en
    // server.js la misma clave canónica (número resuelto) en los dos lados.
    const keyLid74 = { remoteJid: '111222333444555@lid', remoteJidAlt: '573001112233@s.whatsapp.net' };
    const keyNum74 = { remoteJid: '573001112233@s.whatsapp.net' };
    verificar('las dos formas resuelven al mismo número', listaBlanca.numeroRemitente(keyLid74) === '573001112233' && listaBlanca.numeroRemitente(keyNum74) === '573001112233');
    const clienteCanon74 = listaBlanca.numeroRemitente(keyLid74) + '@s.whatsapp.net';
    verificar('la clave canónica es el número', clienteCanon74 === uriel);
    // Control negativo (el bug de la v7.2): pendiente guardado bajo el LID
    // crudo y "sí" con el número: NO se registra y responde "No te entendi".
    const nAntes74 = movimientos().length;
    agent.proponerBaucher(datosBaucher, '111222333444555@lid', { archivo: 'baucher-v74-neg.jpg', concepto: 'Cena planta' });
    r = decir(uriel, 'sí');
    verificar('control: con claves distintas el "sí" no registra', movimientos().length === nAntes74);
    verificar('control: con claves distintas responde "No te entendi"', contiene(r, 'No te entendi'));
    // Camino v7.4: las dos lados usan la clave canónica y el "sí" registra.
    const tarjeta74 = agent.proponerBaucher(datosBaucher, clienteCanon74, { archivo: 'baucher-v74.jpg', concepto: 'Cena planta, centro de costos Concretos PYS' });
    verificar('v7.4: pide confirmar', contiene(tarjeta74, '¿Lo registro así?'));
    r = decir(clienteCanon74, 'sí');
    const mov74 = movimientos()[movimientos().length - 1];
    verificar('v7.4: el "sí" registró el baucher', mov74 && mov74.baucher === 'baucher-v74.jpg' && mov74.valor === 200000);
    verificar('v7.4: guardó el concepto', contiene(mov74.descripcion || '', 'Cena planta'));
  } finally {
    restaurar();
  }

  console.log('\nDespués de restaurar:');
  verificar('movimientos vacíos', movimientos().length === 0);
  verificar('pendientes vacíos', Object.keys(store.leer('pendientes.json', {})).length === 0);
  verificar('config sigue con el placeholder', store.leer('config.json', {}).autorizados[0] === '57XXXXXXXXXX');
  verificar('recordatorios de prueba se restauran al final', !fs.existsSync(path.join(DATA, 'recordatorios.json')));

  console.log('\nResultado: ' + pasadas + ' pasadas, ' + fallidas + ' fallidas.');
  process.exit(fallidas ? 1 : 0);
}

main().catch((e) => { console.error('Error en las pruebas:', e); try { restaurar(); } catch (_) {} process.exit(1); });
