FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY agente.mjs asientos.mjs centros-costo.mjs movimientos-inventario.mjs ./
ENV PUERTO=8787 ESCUCHAR=0.0.0.0 NODE_ENV=production
EXPOSE 8787
USER node
CMD ["node", "agente.mjs"]
