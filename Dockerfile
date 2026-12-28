# AI-Assisted Assessment Platform — production image.
# Node 22 (>=22.13 for the built-in node:sqlite) + the C++ toolchain the sandbox needs.
FROM node:22-bookworm-slim

# g++          -> the C++17 compiler + libstdc++ (STL) the sandbox invokes
# bubblewrap   -> stronger sandbox backend (used when the host kernel/seccomp allow it)
# time         -> /usr/bin/time, for per-run runtime + memory metrics
# ca-certifies -> TLS for any https LLM provider
RUN apt-get update \
 && apt-get install -y --no-install-recommends g++ bubblewrap time ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Deps first (layer cache): vite builds the SPA and tsx runs the server — both are
# devDependencies, so this is a full install, not --omit=dev.
COPY package.json package-lock.json ./
RUN npm ci

# Source, then build the SPA into web/dist (the server serves it).
COPY tsconfig.json tsconfig.web.json vite.config.ts ./
COPY server ./server
COPY shared ./shared
COPY web ./web
RUN npm run build

# Runtime layout: data (app.db, runs/) lives on a volume; the app serves on :5177.
ENV DAP_DATA_DIR=/app/data \
    PORT=5177 \
    NODE_ENV=production \
    ENABLE_INSECURE_SANDBOX=true

VOLUME ["/app/data"]
EXPOSE 5177

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://localhost:5177/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]