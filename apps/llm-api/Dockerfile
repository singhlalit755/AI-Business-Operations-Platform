FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/llm-api/package.json apps/llm-api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/llm-core/package.json packages/llm-core/package.json
COPY packages/tools-core/package.json packages/tools-core/package.json
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/llm-core packages/llm-core
COPY packages/tools-core packages/tools-core
COPY apps/llm-api apps/llm-api

ENV NODE_ENV=production
ENV PORT=4000
ENV DATA_DIR=/data
ENV STORE=file

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then((response)=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "run", "start", "-w", "@aibop/llm-api"]
