FROM node:26-bookworm-slim AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY next.config.ts tsconfig.json ./
COPY src/ ./src/
ARG NEXT_PUBLIC_TELEGRAM_API_ID
ARG NEXT_PUBLIC_TELEGRAM_API_HASH
RUN npm run build

FROM nginx:stable-alpine

COPY deploy/nginx/cloud-tg-auth.conf /etc/nginx/conf.d/cloud-tg-auth.conf
COPY --chmod=0755 deploy/nginx/install-auth-secret.sh /docker-entrypoint.d/40-install-auth-secret.sh
COPY --from=build /app/out/ /usr/share/nginx/html/
EXPOSE 80
