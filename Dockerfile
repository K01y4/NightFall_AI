FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node certs/russian-ca.pem ./certs/russian-ca.pem
USER node
EXPOSE 3001
CMD ["node", "src/server.js"]
