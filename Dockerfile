# 员工服务（BFF）。无第三方依赖，无需 npm install。
FROM node:24-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787
WORKDIR /app
COPY --chown=root:root package.json ./
COPY --chown=root:root scripts ./scripts
COPY --chown=root:root src ./src
COPY --chown=root:root demo ./demo
COPY --chown=root:root server ./server
COPY --chown=root:root config ./config
# build() 在启动时写入 dist/，只有这个目录对运行用户可写。
RUN mkdir -p /app/dist && chown node:node /app/dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "server/main.mjs"]
