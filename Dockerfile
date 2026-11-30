# The BirB Tag web app: built with Node, served by Caddy (docker/Caddyfile).
#   docker compose up -d --build        (compose.yaml)
#   docker build -t birb-tag-web . && docker run -p 8080:80 birb-tag-web

FROM node:24.22.3-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# off: ship the service worker's off switch (docs/offline-and-caching.md).
ARG VITE_BIRB_SW=""
# check:build stops the image on anything the build must not ship.
RUN npm run build && npm run check:build

FROM caddy:2.11.9-alpine
# Not Caddy's own labels: this image is the app.
LABEL org.opencontainers.image.title="birb-tag-web" \
      org.opencontainers.image.description="The BirB Tag web app, served by Caddy" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.url="https://birbtag.com/" \
      org.opencontainers.image.documentation="https://birbtag.com/wiki/" \
      org.opencontainers.image.vendor="BirB Tag" \
      org.opencontainers.image.source="https://github.com/kalibirb/birb-tag-web" \
      org.opencontainers.image.version=""
COPY docker/Caddyfile /etc/caddy/Caddyfile
# A Caddyfile Caddy refuses stops the build, not the container.
RUN XDG_DATA_HOME=/tmp/v XDG_CONFIG_HOME=/tmp/v caddy validate --config /etc/caddy/Caddyfile && rm -rf /tmp/v
COPY --from=build /app/dist /srv/birb/app
EXPOSE 80 443
