# Common Ground: one long-running Node process with its data on a mounted volume.
FROM node:20-alpine

ENV NODE_ENV=production \
    PORT=3456 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY public ./public

# Data (accounts, workspaces, uploads) lives outside the image so it survives redeploys
RUN mkdir -p /data/uploads && chown -R node:node /data
VOLUME ["/data"]
USER node

EXPOSE 3456
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3456)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
