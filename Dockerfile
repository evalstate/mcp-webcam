FROM node:24-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:24-alpine AS runtime

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

ENV NODE_ENV=production
ENV PORT=3333
ENV BIND_HOST=0.0.0.0
ENV MCP_TRANSPORT_MODE=http

EXPOSE 3333

CMD ["sh", "-c", "exec node dist/node/server/cli.js --port \"$PORT\""]
