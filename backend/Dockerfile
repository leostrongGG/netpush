FROM node:24-alpine AS builder
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --omit=dev
COPY --from=builder /usr/src/app/dist ./dist
USER node
EXPOSE 3333
CMD ["node", "dist/index.js"]
