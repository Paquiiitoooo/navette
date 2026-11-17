# Construit depuis la racine du projet : docker compose -f server/docker-compose.yml up -d --build
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY server ./server
RUN node server/build.mjs

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=8787
COPY --from=build /app/server/dist/server.mjs ./server.mjs
USER node
VOLUME /data
EXPOSE 8787
CMD ["node", "server.mjs"]
