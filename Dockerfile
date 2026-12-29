# Production Dockerfile for PrivateRoom backend (builds from repository root
# so @privateroom/shared is compiled and bundled cleanly without symlinks).
FROM node:22-alpine AS builder
WORKDIR /app

# 1. Build shared package
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src

# 2. Install server dependencies (temporarily omit local file: link, then sync built dist)
WORKDIR /app/server
COPY server/package.json server/package-lock.json* ./
RUN npm install --ignore-scripts

# 3. Compile @privateroom/shared using server's TypeScript and replace symlink with real dir
WORKDIR /app
RUN /app/server/node_modules/.bin/tsc -p /app/packages/shared/tsconfig.json
RUN rm -rf /app/server/node_modules/@privateroom/shared \
  && mkdir -p /app/server/node_modules/@privateroom/shared/dist \
  && cp /app/packages/shared/package.json /app/server/node_modules/@privateroom/shared/package.json \
  && cp -r /app/packages/shared/dist/. /app/server/node_modules/@privateroom/shared/dist/

# 4. Compile server TypeScript
COPY server/tsconfig.json ./server/
COPY server/src ./server/src
WORKDIR /app/server
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

COPY --from=builder /app/server/package.json ./package.json
COPY --from=builder /app/server/node_modules ./node_modules
COPY --from=builder /app/server/dist ./dist

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
