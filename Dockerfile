FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=3000 DB_FILE=/data/pushups.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY scripts ./scripts
COPY public ./public
RUN mkdir /data && chown node:node /data
# Commit, aus dem das Image stammt. /healthz gibt ihn aus, daran erkennt die CI die neue Version.
# Als Datei, weil Portainer beim Webhook die Umgebungsvariablen des alten Containers übernimmt.
ARG VERSION=dev
RUN echo "$VERSION" > VERSION
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/index.js"]
