# Puente WhatsApp Waffe v7.4 — imagen para EasyPanel (VPS propio)
FROM node:20-slim

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# La sesión de WhatsApp (auth/) y los datos (data/) viven en el volumen /data,
# para que sobrevivan a reinicios y actualizaciones. En el primer arranque se
# siembran los datos iniciales que trae el paquete.
RUN mkdir -p /data && cp -rn /app/data /data/data 2>/dev/null || true
VOLUME ["/data"]

EXPOSE 3000
CMD ["sh", "-c", "mkdir -p /data/data /data/auth && cp -rn /app/data/. /data/data/ 2>/dev/null; node server.js"]
