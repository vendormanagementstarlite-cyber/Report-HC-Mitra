FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV CHROME_PATH=/usr/bin/chromium DATA_DIR=/data PORT=3000 NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.mjs"]
