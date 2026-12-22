# 采用轻量 Node 官方 Debian-slim 镜像 (针对 RSK-01, RSK-10: 原生提供 glibc 2.36，完美兼容 onnxruntime-node 与 sharp 官方二进制，压缩镜像体积约 120MB)
FROM node:24-bookworm-slim AS builder

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && corepack prepare pnpm@latest --activate && pnpm install --frozen-lockfile --ignore-scripts

COPY . .
RUN pnpm build
# 裁剪开发依赖以减小镜像体积
RUN pnpm prune --prod

# 生产运行镜像
FROM node:24-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
# 预先设置本地 ONNX 权重目录 (针对 RSK-08) 与内存堆上限
ENV MASKRA_MODEL_DIR=/app/configs/models
ENV NODE_OPTIONS="--max-old-space-size=1024"
# 可选：生产合规环境开启安全异常日志过滤 (针对 RSK-05, 1 为启用)
# ENV MASKRA_SECURE_LOG=1

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/configs ./configs

# 确保 node 用户拥有权限
RUN chown -R node:node /app

# 非 root 用户安全运行
USER node

ENTRYPOINT ["node", "dist/cli/index.js"]
CMD ["--help"]
