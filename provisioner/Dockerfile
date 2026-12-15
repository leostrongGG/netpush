FROM binwiederhier/ntfy:v2.38.4 AS ntfy
FROM node:24-alpine
COPY --from=ntfy /usr/bin/ntfy /usr/local/bin/ntfy
COPY server.mjs guards.mjs /app/
USER node
CMD ["node", "/app/server.mjs"]
