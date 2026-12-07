# Puente WhatsApp Waffe J&G — versión Railway (prueba gratis)

Puente por QR (Baileys) listo para Railway. Es el mismo puente de
`waffe-puente-qr-v1`, con dos ajustes para la nube: escucha en el puerto
que Railway asigne (`PORT`) y guarda la sesión y los datos en la carpeta
del Volumen (`DATA_DIR`).

## Qué hace falta antes

- Cuenta en [railway.app](https://railway.app) (plan Trial gratis: $5 de
  crédito, sin tarjeta).
- Este código en un repo de GitHub (o subirlo con el CLI de Railway).

## Pasos en Railway (plan Trial, gratis)

1. En Railway: **New Project → Deploy from GitHub repo** y elige el repo
   con este código. Railway detecta Node solo y corre `npm install`.
2. En el servicio, pestaña **Variables**, agrega:
   - `DATA_DIR` = `/data`
   - `APP_URL` = `https://waffejyg.com/panel` (la URL del panel web; sin `/` al final)
   - `BRIDGE_KEY` = la misma clave que está en el `config.php` del panel (`bridge_key`). Si el panel todavía tiene la de ejemplo (`CAMBIAR_CLAVE_LARGA_ALEATORIA`), el API responde 500 y nada se sincroniza: primero hay que poner una clave real en el panel.
   - (El `PORT` lo pone Railway solo, no lo agregues.)
   Sin `APP_URL` o sin `BRIDGE_KEY`, el puente funciona igual pero los registros quedan solo en el puente (se pueden poner también en la pestaña Configuración del panel, campos "URL del panel web" y "Clave del puente"; mandan las variables si existen).
3. En el servicio, pestaña **Volumes → New Volume**, monto en `/data`.
   Ahí vive la sesión de WhatsApp (`auth/`) y los datos (`data/`). Sin
   volumen, cada reinicio pierde el login y toca escanear el QR de nuevo.
4. En el servicio, **Settings → Generate Domain** para tener la URL
   pública del panel.
5. Espera el deploy. Abre el dominio: sale el panel del puente.
6. En el panel, en configuración, pon el **número de prueba** de Uriel
   (con 57 adelante) y guarda.
7. Escanea el QR que sale en el panel con el WhatsApp del **número de
   prueba, nunca el principal**. Prueba un pago por texto y un baucher
   con su texto ("Abono diseños web").

## Ojo con la versión gratis

- **El plan gratis se duerme cuando no se usa** y al dormirse se
  desconecta el WhatsApp. Sirve para probar que todo funciona, pero
  para que el puente quede prendido 24/7 hay que pasar al plan Hobby
  ($5/mes).
- **El panel queda público** (así es como se escanea el QR). Úsalo solo
  para la prueba, con el número de prueba y sin datos reales.
- Baileys 6.17.16 tiene una vulnerabilidad conocida: piloto solo con
  número de prueba.

## Para uso real (después de la prueba)

- Plan Hobby ($5/mes): el servicio no se duerme.
- El panel debería protegerse con clave antes de exponerlo con datos
  reales, o no generar dominio público y usar solo los logs.
- Cuando la app web (v2) esté en vivo en Ferozo, el puente se conecta
  a ella con la clave nueva del panel (`api/bridge.php`).
