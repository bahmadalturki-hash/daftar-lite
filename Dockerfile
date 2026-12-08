# دفتر لايت — no npm packages at all, so the image is just Node + the app files.
FROM node:22-alpine
ENV NODE_ENV=production DB_FILE=/data/daftar-lite.db PORT=3000
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
