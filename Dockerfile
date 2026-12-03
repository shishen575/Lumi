# Railway などのコンテナ環境用(Pterodactyl では使いません)
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
ENV NODE_ENV=production
# glibc のメモリの取り分(アリーナ)を減らして、RSS の膨らみを抑える(メモリの小さいプラン向け)
ENV MALLOC_ARENA_MAX=2
# データ(SQLite)は、ボリュームを /app/data に割り当てて保存する
CMD ["node", "src/index.js"]
