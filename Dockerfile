FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node src/ ./src/
USER node
ENV PORT=8080 SEARCH_PROFILE=hosted DUEL_CANDIDATE=time-routes
EXPOSE 8080
CMD ["node", "src/server.mjs"]
