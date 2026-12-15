FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src/ ./src/
COPY db/ ./db/
COPY public/ ./public/
COPY deploy/db.sh ./deploy/db.sh
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
