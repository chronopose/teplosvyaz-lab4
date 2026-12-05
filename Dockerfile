FROM node:24-alpine
WORKDIR /app
ENV HOST=0.0.0.0 PORT=3210
COPY --chown=node:node package.json server.mjs ./
COPY --chown=node:node public ./public
USER node
EXPOSE 3210
CMD ["node", "server.mjs"]
