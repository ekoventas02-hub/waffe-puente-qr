// baucher.js — Lectura de baucheres (fotos y PDF de comprobantes).
//
// GENERICO: sirve para Nequi, Daviplata, Bancolombia, Davivienda,
// BBVA y cualquier otro comprobante en español. NO depende del layout
// de ningún banco: busca el monto con $, la fecha, la referencia o
// código, el destinatario y el origen, en cualquier comprobante. Si
// mañana cambia el diseño de Nequi o el pago es de otro banco, la
// extracción sigue buscando lo mismo, no una posición fija en la
// imagen. Formatos ya contemplados:
//   - Nequi "Envío Realizado": Para / ¿Cuánto? / Número Nequi /
//     Fecha / Referencia.
//   - Bancolombia "¡Transferencia exitosa!": Comprobante No. /
//     Valor de la transferencia / Producto destino (el receptor) /
//     Producto origen (la cuenta de donde salió, nunca el receptor).
//   - Daviplata y bancos en general: Valor / Destinatario / Fecha /
//     No. de aprobación / Transacción.
//
// UN SOLO PUNTO DE ENTRADA: leerBaucher(rutaArchivo, config).
//   config.lectorBaucher: 'ocr' | 'vision'
//   - 'ocr' (hoy, el que viene por defecto): Tesseract.js en español
//     para fotos, y texto incrustado con pdfjs-dist para PDF.
//   - 'vision' (después): IA multimodal por API. NO está implementado
//     y NO se activa solo: sin clave API, leerBaucher avisa con un
//     error claro y no inventa ninguna lectura. Cuando Alejo decida
//     pagarlo, solo hay que implementar leerConVision() con la clave;
//     el resto del flujo (server.js, cerebro.js, confirmación) no se
//     toca, porque solo llama a leerBaucher().
// La confirmación manual de Uriel antes de registrar es obligatoria
// con cualquier lector: el OCR se equivoca y un baucher mal leído es
// plata mal registrada.
//
// Realidad del OCR: una foto borrosa, oscura o un pantallazo del chat
// se lee mal. El monto suele salir bien, pero la fecha o la referencia
// a veces no. Por eso lo que no se pudo leer queda en null y el agente
// lo pregunta en la confirmación.

const fs = require('fs');

const MESES = {
  enero: '01', ene: '01', jan: '01',
  febrero: '02', feb: '02',
  marzo: '03', mar: '03',
  abril: '04', abr: '04', apr: '04',
  mayo: '05', may: '05',
  junio: '06', jun: '06',
  julio: '07', jul: '07',
  agosto: '08', ago: '08', aug: '08',
  septiembre: '09', setiembre: '09', sep: '09',
  octubre: '10', oct: '10',
  noviembre: '11', nov: '11',
  diciembre: '12', dic: '12', dec: '12',
};

function aNumero(texto) {
  if (texto == null) return null;
  const limpio = String(texto).replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, '');
  const v = parseFloat(limpio);
  return Number.isFinite(v) ? Math.round(v) : null;
}

// --- Extracción genérica de campos desde el texto del comprobante ---

// Monto: primero una línea con etiqueta de valor (cuánto, valor,
// valor de la transferencia, monto, total, importe); si no, el monto
// con separadores de miles más grande que no sea teléfono ni
// referencia; por último, $ + dígitos.
function extraerMontoBaucher(texto) {
  const t = texto || '';
  let m = t.match(/(?:cu[aá]nto|valor\s+de\s+la\s+transferencia|valor\s+de\s+la\s+transacci[óo]n|valor\s+transferido|valor\s+enviado|valor\s+pagado|valor|monto|total|importe)\s*\??\s*:?\s*\$?\s*([\d.,]+)/i);
  if (m) {
    const v = aNumero(m[1]);
    if (v) return v;
  }
  const candidatos = [];
  const re = /\$?\s*(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?)/g;
  let mm;
  while ((mm = re.exec(t)) !== null) {
    const v = aNumero(mm[1]);
    if (v && v >= 1000) candidatos.push(v);
  }
  if (candidatos.length) return Math.max(...candidatos);
  m = t.match(/\$\s*(\d{4,})/);
  if (m) return parseInt(m[1], 10);
  return null;
}

// Destinatario (el que RECIBE): renglón con etiqueta Para /
// Destinatario / Beneficiario / Enviado a / Producto destino (el
// nombre viene en el mismo renglón o en el siguiente). El receptor
// es el DESTINO, nunca el origen: "Producto origen" no se toca.
// Ojo: el OCR a veces mete una letra suelta ("Producto destino a")
// o parte el texto en dos renglones; un resto de 1-2 caracteres se
// ignora y se toma el renglón siguiente.
function extraerDestinatario(texto) {
  const lineas = String(texto || '').split(/\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    if (!/^(?:para|destinatario|beneficiario|enviado a|producto destino|destino)\b/i.test(linea)) continue;
    // Nombre en el mismo renglón, después de la etiqueta.
    const m = linea.match(/^(?:para|destinatario|beneficiario|enviado a|producto destino|destino)\s*:?\s*(.+)$/i);
    if (m) {
      let nombre = m[1].split('/')[0].trim();
      nombre = nombre.replace(/\s+(nequi|daviplata|bancolombia)\s*$/i, '').trim();
      nombre = nombre.replace(/\s*\d{7,}\s*$/, '').trim();
      if (nombre.length >= 3) return nombre;
    }
    // Etiqueta sola (o con una letra suelta del OCR): el nombre viene
    // en el renglón siguiente.
    if (lineas[i + 1]) {
      const nombre = lineas[i + 1].replace(/[^A-Za-zÁÉÍÓÚÜÑñ ]/g, '').trim();
      if (nombre.length >= 3) return nombre;
    }
  }
  const m = String(texto).match(/(?:para|destinatario|beneficiario|enviado a|producto destino|destino)\s*:?\s*([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑñ ]{2,40})/i);
  return m ? m[1].trim() : null;
}

// Origen (de donde salió la plata): renglón "Producto origen ..."
// (Bancolombia) u "Origen: ...". Solo informativo: el receptor
// siempre es el destino, no esto. Igual que el destino, el OCR
// puede partirlo en dos renglones o meter una letra suelta.
function extraerOrigen(texto) {
  const lineas = String(texto || '').split(/\n/).map((l) => l.trim()).filter(Boolean);
  const t = String(texto);
  // Si después de "Producto origen" viene la terminación de la
  // cuenta (*9573), se agrega al origen (sin duplicarla).
  function conCuenta(origen) {
    const idx = t.toLowerCase().indexOf('producto origen');
    if (idx >= 0) {
      const mNum = t.slice(idx).match(/\*(\d{4})\b/);
      if (mNum && !origen.includes(mNum[1])) origen += ' *' + mNum[1];
    }
    return origen;
  }
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    if (!/^(?:producto origen|origen)\b/i.test(linea)) continue;
    const m = linea.match(/^(?:producto origen|origen)\s*:?\s*(.+)$/i);
    if (m) {
      const origen = m[1].split('/')[0].trim();
      if (origen.length >= 3) return conCuenta(origen);
    }
    if (lineas[i + 1] && lineas[i + 1].trim().length >= 3) {
      return conCuenta(lineas[i + 1].trim());
    }
  }
  return null;
}

// Número de cuenta / Nequi / Daviplata / celular destino: renglón con
// etiqueta Número / Cuenta / Celular / Destino, o un celular de 10
// dígitos que empiece por 3.
function extraerNumero(texto) {
  const t = texto || '';
  let m = t.match(/(?:n[uú]mero|cuenta|celular|destino|nequi|daviplata)\s*(?:de\s*(?:cuenta|nequi|daviplata|destino))?\s*[:\/]?\s*([\d\s\-]{7,16})/i);
  if (m) {
    const d = m[1].replace(/\D/g, '');
    if (d.length >= 7 && d.length <= 11) return d;
  }
  m = t.match(/\b(3\d{9})\b/);
  return m ? m[1] : null;
}

// Fecha: "05 de diciembre de 2026", "29 Nov 2026", "29/11/2026",
// "2026-11-29". Mes en español (largo o abreviado) o en inglés
// abreviado (Jan, Feb, Nov...), como sale en la app de Bancolombia.
// Hora opcional: 08:26 p. m. o 20:26.
function extraerFecha(texto) {
  const t = texto || '';
  let fecha = null;
  let m = t.match(/(\d{1,2})\s*de\s*(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s*de\s*(\d{4})/i);
  if (m) {
    fecha = `${m[3]}-${MESES[m[2].toLowerCase()]}-${String(m[1]).padStart(2, '0')}`;
  } else {
    m = t.match(/(\d{1,2})\s*(ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic|jan|apr|aug|dec)\.?\s*(\d{4})/i);
    if (m) {
      fecha = `${m[3]}-${MESES[m[2].toLowerCase()]}-${String(m[1]).padStart(2, '0')}`;
    } else {
      m = t.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
      if (m) {
        fecha = `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
      } else {
        m = t.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
        if (m) {
          fecha = `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
        }
      }
    }
  }
  let hora = null;
  const h = t.match(/(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?/i);
  if (h) {
    let hh = parseInt(h[1], 10);
    if (/p/i.test(h[3]) && hh < 12) hh += 12;
    if (/a/i.test(h[3]) && hh === 12) hh = 0;
    hora = `${String(hh).padStart(2, '0')}:${h[2]}`;
  } else {
    const h2 = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (h2) hora = `${String(h2[1]).padStart(2, '0')}:${h2[2]}`;
  }
  return { fecha, hora };
}

// Referencia / código de la operación: renglón con etiqueta
// Referencia, Ref., Código, Transacción, Nro. de transacción,
// Comprobante (No.), Aprobación o CUS. El separador puede ser ":",
// "No.", "N°" o "#".
function extraerReferencia(texto) {
  const t = texto || '';
  const m = t.match(/(?:referencia|ref\.?|c[oó]digo|transacci[óo]n|nro\.?\s*de\s*transacci[óo]n|comprobante|aprobaci[óo]n|cus|n[úu]mero\s*de\s*operaci[óo]n)\s*(?::|No\.?|N°|Nro\.?|#)?\s*([A-Za-z0-9][A-Za-z0-9\-]{3,20})/i);
  return m ? m[1].toUpperCase() : null;
}

// Lee un texto de baucher (salida de OCR o de PDF) y saca los campos.
// Devuelve { monto, destinatario, numero, origen, fecha, hora,
// referencia, tipo, texto }. tipo: 'gasto' si es un envío/pago
// realizado, 'ingreso' si es un recibido.
function parsearTextoBaucher(texto) {
  const t = texto || '';
  const { fecha, hora } = extraerFecha(t);
  const esRecibido = /recibiste|recibido|recib[ií]|te enviaron|te consignaron|te transfirieron|dinero recibido|ingreso recibido/i.test(t);
  return {
    monto: extraerMontoBaucher(t),
    destinatario: extraerDestinatario(t),
    numero: extraerNumero(t),
    origen: extraerOrigen(t),
    fecha,
    hora,
    referencia: extraerReferencia(t),
    tipo: esRecibido ? 'ingreso' : 'gasto',
    texto: t,
  };
}

// --- Lectores (módulo reemplazable) ---

// OCR de una imagen (jpg/png) con Tesseract.js, en español.
async function leerImagen(rutaArchivo) {
  const Tesseract = require('tesseract.js');
  const { data } = await Tesseract.recognize(rutaArchivo, 'spa', { logger: () => {} });
  return data.text || '';
}

// Texto de un PDF con texto incrustado (comprobante generado por el
// banco, no foto). Si el PDF es solo una imagen escaneada, no trae
// texto y devuelve ''.
async function leerPdf(rutaArchivo) {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const datos = new Uint8Array(fs.readFileSync(rutaArchivo));
  const doc = await pdfjsLib.getDocument({ data: datos, disableWorker: true }).promise;
  let texto = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const pagina = await doc.getPage(i);
    const contenido = await pagina.getTextContent();
    texto += contenido.items.map((it) => it.str || '').join('\n') + '\n';
  }
  return texto;
}

// Lector por OCR (el de hoy): foto -> Tesseract, PDF -> texto incrustado.
async function leerConOcr(rutaArchivo) {
  const esPdf = /\.pdf$/i.test(rutaArchivo || '');
  const texto = esPdf ? await leerPdf(rutaArchivo) : await leerImagen(rutaArchivo);
  const campos = parsearTextoBaucher(texto);
  return { ...campos, lector: 'ocr', sinTexto: !texto.trim() };
}

// Lector por IA de visión (para después). NO implementado: requiere
// una clave API de un proveedor multimodal (p. ej. OpenAI, Anthropic
// o Google) y una decisión de costo por imagen. Si alguien pone
// "vision" en config sin clave, esto avisa y no inventa lectura.
async function leerConVision(/* rutaArchivo, config */) {
  throw new Error(
    'El lector de visión (IA) no está configurado: falta la clave API del proveedor multimodal. ' +
    'Mientras tanto, usa lectorBaucher "ocr" en config.json.'
  );
}

// UNICO PUNTO DE ENTRADA para leer un baucher.
// config.lectorBaucher: 'ocr' (por defecto) o 'vision'.
// Devuelve los campos extraídos + lector usado. Nunca inventa campos:
// lo que no se pudo leer queda en null y el agente lo pregunta.
async function leerBaucher(rutaArchivo, config) {
  const modo = (config && config.lectorBaucher) || 'ocr';
  if (modo === 'vision') return leerConVision(rutaArchivo, config);
  return leerConOcr(rutaArchivo);
}

module.exports = { leerBaucher, parsearTextoBaucher, extraerMontoBaucher, leerImagen, leerPdf };
