# Puente WhatsApp (QR) — Waffe J&G Ingeniería (v1.0.0)

Tu herramienta propia para Waffe J&G Ingeniería: **código tuyo, servidor tuyo, datos tuyos**. No usa Evolution API, n8n, Twilio ni ningún servicio de terceros. La única librería externa es **Baileys** (código abierto, licencia MIT), que es la que habla con WhatsApp Web para la conexión por QR. Tus mensajes no pasan por nadie más.

## La idea en una frase

Uriel escribe por WhatsApp **"pago realizado a Proveedor Ejemplo $150.000"** y queda registrado. Cuando pide **"gastos del día"**, el agente le manda el dato por WhatsApp. Si manda la **foto del comprobante** con el texto **"Abono diseños web"**, el agente lee el baucher, junta el motivo del texto y lo muestra todo junto para que Uriel confirme antes de registrar. Y **todo queda en la app web automáticamente**, porque los dos usan los mismos datos (la carpeta `data/`).

## Qué hace

**Registra desde WhatsApp (lenguaje natural):**
- `"pago realizado a Proveedor Ejemplo $150.000"` → gasto
- `"gasto de combustible $80.000"` → gasto
- `"ingreso de Cliente Ejemplo $2.000.000"` → ingreso
- `"venta de arena $660.000"` → ingreso (venta)
- `"prestamo a Cliente Ejemplo $500.000"` → préstamo
- `"viaje de Origen Ejemplo a Destino Ejemplo recebo ABC-123"` → viaje (pregunta el valor si la ruta no está en la tabla de fletes)
- También entiende `"2 millones"`, `"50 mil"`, `"150000"`. Si falta el monto o el nombre, **lo pregunta** y lo completa en el siguiente mensaje. Sin monto no registra nada, no inventa.

**Regla de oro: nada se registra sin que Uriel diga que sí.** Antes de guardar, el agente muestra lo que entendió y pregunta. Si Uriel corrige el valor ("no, fueron 180.000") se actualiza y se vuelve a preguntar. Si dice "no", no se registra nada.

**"gastos del día" es una pregunta, nunca un gasto nuevo.** `"gastos del día"`, `"¿cuánto gasté hoy?"`, `"ingresos de hoy"`, `"resumen del día"` responden la consulta; jamás crean un movimiento.

**Baucheres (fotos y PDF de comprobantes):**
- Uriel manda la foto del comprobante (Nequi, Daviplata, Bancolombia o cualquier banco) **con un texto diciendo para qué fue el pago** ("Abono diseños web").
- El texto puede ir como caption de la foto, o como mensaje justo antes o justo después (ventana de 5 minutos, mismo remitente). El agente junta las dos cosas: los números del baucher + el motivo del texto.
- Muestra todo junto (monto, destinatario, número, fecha, referencia, origen, concepto) y **solo pregunta "¿para qué fue el pago?" si el texto no trae el motivo**.
- La foto queda guardada como respaldo en `data/baucheres/` y se ve desde el panel.
- El lector es **genérico, no solo Nequi**: busca el monto con $, la fecha, la referencia y el destinatario en cualquier comprobante. En Bancolombia el destinatario es el "Producto destino" (el receptor); el "Producto origen" es la cuenta de donde salió la plata y nunca se confunde con el receptor.
- El OCR depende de la calidad de la foto: en capturas de chat oscuras con el comprobante pequeño, a veces solo lee bien el monto. Lo que no lee queda como "no lo leí" y Uriel lo corrige antes de confirmar. **La confirmación manual es obligatoria siempre.**
- Los PDF con texto incrustado (los que genera el banco) se leen directo; si el PDF es solo una foto escaneada, se pide la foto.

**Responde por WhatsApp:**
- `"gastos del dia"` / `"gastos de hoy"` / `"¿cuánto gasté hoy?"` / `"gastos de ayer"` → la lista con su total
- `"ingresos de hoy"`, `"resumen del dia"` → ingresos, gastos, préstamos y neto del día
- `"saldo"` → ingresos, gastos, préstamos y saldo general
- `"cuentas por cobrar"` → quién debe y cuánto
- `"cuanto me debe Cliente Ejemplo"` → lo que debe ese cliente
- `"flete de Origen Ejemplo a Destino Ejemplo"` → el valor por viaje (si la ruta está en la tabla)
- `"ayuda"` → muestra todo lo que puede hacer

**La app web (panel en http://localhost:3000):**
- WhatsApp: ver el QR y el estado de la conexión.
- Probar: chatea con el agente como si fuera WhatsApp (registra de verdad).
- Movimientos: la base maestra, con filtros por tipo, centro de costo, fecha y búsqueda; también se puede agregar a mano. La columna Baucher enlaza a la foto guardada.
- Exportar CSV: descarga todos los movimientos (con los filtros aplicados) para Excel.
- Resumen, Viajes, Cuentas por cobrar, Fletes, Lo que sabe, Configuración.

**Enseñar:** el dueño le habla en modo Enseñar y el agente aprende. Ejemplo: `Enseña: cuando pregunten por el flete de Origen Ejemplo, responde que vale $330.000`. Lo que aprende queda guardado y lo consulta antes de responder. Enseñar NO reentrena nada: es guardar apuntes que el agente lee cada vez.

## Datos que trae

El puente arranca **vacío, a propósito**: `data/movimientos.json`, `data/viajes.json`, `data/cxc.json` y `data/fletes.json` vienen en `[]`, sin cifras de ejemplo ni saldos inventados. Lo primero que se registra es lo primero que aparece. Los centros de costo y los clientes se agregan en el panel (Configuración) o se cargan cuando Uriel los escriba por WhatsApp.

**Haz copia de la carpeta `data/` de vez en cuando: ahí está toda la plata.** Y no borres la carpeta `auth/` una vez vinculado WhatsApp: ahí queda la sesión (si se borra, hay que escanear el QR de nuevo).

## Instalar en Windows (paso a paso)

1. **Instala Node.js:** entra a https://nodejs.org, descarga la versión LTS (la que dice "Recommended"), instálala con todo por defecto y reinicia el computador si te lo pide.
2. **Descarga este zip y extráelo** en una carpeta, por ejemplo `C:\waffe-puente`.
3. **Abre una terminal en esa carpeta:** clic en la barra de direcciones del Explorador, escribe `cmd` y Enter. O abre el menú Inicio, escribe `cmd`, ábrelo y escribe `cd C:\waffe-puente`.
4. **Instala las dependencias:** escribe `npm install` y Enter. Espera a que termine (descarga Baileys, Tesseract y pdfjs).
5. **Configura la lista blanca:** abre `data\config.json` con el Bloc de notas y escribe el número de Uriel en `autorizados` (solo dígitos, con el 57 adelante, por ejemplo `"573001112233"`), y en `duenoTelefono` el mismo número. **Mientras la lista tenga el ejemplo `57XXXXXXXXXX`, el puente no atiende a nadie por WhatsApp.** Guarda el archivo.
6. **Arranca el puente:** escribe `node server.js` y Enter. Debe decir `Agente de WAFFE corriendo en http://localhost:3000`.
7. **Abre el panel:** en el navegador entra a `http://localhost:3000`. Verás el QR.
8. **Vincula WhatsApp — PRIMERO CON UN NÚMERO DE PRUEBA:** en el celular, WhatsApp → Ajustes → Dispositivos vinculados → Vincular un dispositivo, y escanea el QR del panel. El QR no es oficial: si el número principal se usa para automatizar, WhatsApp lo puede bloquear. Cuando el piloto funcione con el número de prueba, se pasa al principal o a la API oficial de Meta.
9. **Prueba:** desde el número de prueba escribe `"pago realizado a Proveedor Ejemplo $150.000"`, confirma con `"sí"`, y luego `"gastos del dia"`. En el panel (pestaña Movimientos) debe aparecer el pago.
10. **Prueba el baucher:** manda la foto de un comprobante con el texto `"Abono diseños web"` (como caption o como mensaje aparte). El agente muestra lo que leyó; corrige si algo salió mal y confirma con `"sí"`.

**El puente tiene que estar prendido siempre que Uriel lo use.** Si se cierra la terminal, se apaga. Mientras es piloto, déjalo corriendo en el computador; para que ande 24/7 sin depender del PC, la ruta es un VPS (servidor prendido siempre). No corre en hosting compartido (Hostinger/WordPress): ahí no se puede dejar un proceso de Node prendido.

## Probar sin WhatsApp

En la carpeta del proyecto: `npm test` (o `node probar.js`). Corre 89 pruebas del cerebro, el lector de baucheres y la lista blanca (registros con confirmación, preguntas que no registran, baucher con y sin concepto, corrección del concepto, lector genérico Nequi/Bancolombia/Daviplata, PDF con texto, lista blanca) y restaura los datos vacíos al final. En este equipo pasaron 89/89.

## Archivos del proyecto

- `server.js` — servidor web + conexión WhatsApp por QR + descarga de baucheres.
- `cerebro.js` — el cerebro: entiende los mensajes, registra y responde (con confirmación siempre).
- `baucher.js` — lector de baucheres: un solo punto de entrada `leerBaucher(ruta, config)`. `config.lectorBaucher` es `'ocr'` (hoy) o `'vision'` (para después).
- `conceptos.js` — guarda el texto suelto que puede ser el motivo de un baucher (ventana de 5 minutos).
- `listaBlanca.js` — solo los números de `config.autorizados` (y el dueño) pueden usar el puente.
- `store.js` — guarda y lee los datos (archivos JSON en `data/`).
- `public/index.html` — el panel web.
- `data/` — todos los datos (movimientos, viajes, cxc, fletes, config, conocimiento, baucheres guardados).
- `spa.traineddata` — datos del OCR en español, ya incluidos para que la primera lectura no tenga que descargarlos.
- `probar.js` — pruebas automáticas (89).
- `package.json` — dependencias (Baileys + qrcode + Tesseract.js + pdfjs-dist).

## Cambiar el lector de baucheres a IA de visión (para después)

Hoy el lector es OCR (`lectorBaucher: "ocr"` en `data/config.json`): gratis, sin clave, corre en el mismo computador. Si más adelante el OCR se queda corto con fotos difíciles, el cambio a IA de visión (API multimodal) es **un solo módulo**: hay que implementar `leerConVision` en `baucher.js` (hoy avisa que falta la clave API) y poner `"lectorBaucher": "vision"` en `config.json`. El resto del flujo —descarga, tarjeta, concepto, confirmación, registro, panel— no se toca. Eso sí: la visión por API cobra por imagen y necesita una clave API; es una decisión de costo, no se activa sola.

## Advertencias del piloto

- **Baileys 6.17.16 tiene una vulnerabilidad conocida** (suplantación de identidad, GHSA-qvv5-jq5g-4cgg): por eso el piloto va **solo con número de prueba**. La versión recomendada es 6.7.22+ o 7.0.0, pero esta es la versión probada con la base del agente de ventas; si el piloto pasa a uso real, hay que actualizar Baileys y volver a probar la conexión.
- **WhatsApp puede bloquear números que usan QR no oficial.** Nunca vincules el número principal sin antes probar con uno de prueba.
- **El OCR no es perfecto:** en fotos borrosas, cortadas o capturas de chat oscuras puede leer mal el monto o el destinatario. Por eso la confirmación manual es obligatoria: si algo salió mal en la tarjeta, Uriel lo corrige con un mensaje antes de decir "sí".
- **No mueve plata ni hace transferencias:** solo registra y consulta.
- **No es la API oficial de Meta:** es QR, con su riesgo de bloqueo. Para el número principal, la ruta es la API oficial cuando el piloto genere con qué pagarla.

## Lo que NO hace (todavía)

- No lee audios ni notas de voz (solo texto y fotos/PDF de comprobantes).
- No mueve plata ni hace transferencias: solo registra y consulta.
- No corrige errores de lo ya registrado por sí solo: si un dato quedó mal, se corrige en el panel.
- No tiene IA de visión: el lector de hoy es OCR. El camino para la visión está listo (ver arriba), sin clave ni costo por ahora.
