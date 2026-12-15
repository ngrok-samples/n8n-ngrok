# n8n-ngrok as a container: the tunnel sidecar for the Docker Compose setup.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# The image only runs node. Remove the npm, npx and corepack bundled with the base image: they're never
# used here, and their dependencies are what image scanners flag.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY policies ./policies
USER node
ENTRYPOINT ["node", "/app/dist/cli.js"]
# Compose sidecar defaults: tunnel to the "n8n" service, wait for it to boot, URL is set by compose.
CMD ["--tunnel-only", "--host", "n8n", "--wait", "600", "--n8n-configured", "--local-url", "http://localhost:5678"]
