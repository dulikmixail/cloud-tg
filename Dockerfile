FROM node:26-bookworm-slim AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY next.config.ts tsconfig.json ./
COPY src/ ./src/
RUN npm run build

FROM nginx:stable-alpine

COPY deploy/nginx/cloud-tg-auth.conf /etc/nginx/conf.d/cloud-tg-auth.conf
COPY --from=build /app/out/ /usr/share/nginx/html/
EXPOSE 80
