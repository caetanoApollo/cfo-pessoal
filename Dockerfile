# CFO pessoal: imagem única (app + PWA). Roda em ARM (Ampere da Oracle) e em x86.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
# tsx roda o servidor TypeScript direto; por isso as dependências de desenvolvimento ficam.
RUN npm ci --include=dev && npm cache clean --force
COPY --from=build /app/dist-web ./dist-web
COPY tsconfig.json ./
COPY db ./db
COPY src ./src
COPY scripts ./scripts
RUN mkdir -p /data && chown node:node /data
ENV HOST=0.0.0.0 PORT=5173 WEBHOOK_PORT=8787 CFO_DATA_DIR=/data TRUST_PROXY=1 NODE_ENV=production
USER node
EXPOSE 5173 8787
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:5173/api/session').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "tsx", "scripts/serve.ts"]
