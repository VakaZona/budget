FROM node:24.22.1-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --chown=node:node server.mjs ./
COPY --chown=node:node public ./public
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
