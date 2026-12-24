FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# Éditeur de code (CodeMirror) : assemblé ici, servi par Core (aucun fichier chargé depuis l'extérieur).
COPY web ./web
COPY web-src ./web-src
RUN npm run build:editeur

FROM node:22-alpine
ENV NODE_ENV=production
# zip et unzip : archives des versions et import d'archives ; git et ssh : récupération des dépôts (lecture seule).
RUN apk add --no-cache zip unzip git openssh-client
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY lang ./lang
COPY migrations ./migrations
COPY VERSION ./VERSION
COPY --from=build /app/web ./web
COPY agent ./agent
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
