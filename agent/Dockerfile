FROM node:22-alpine
RUN apk add --no-cache docker-cli docker-cli-buildx docker-cli-compose unzip
WORKDIR /agent
COPY agent.mjs ./
CMD ["node", "agent.mjs"]
