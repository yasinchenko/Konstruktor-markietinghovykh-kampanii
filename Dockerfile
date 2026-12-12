FROM node:24-bookworm AS app
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm db:generate
RUN pnpm --filter @workspace/api-server run build
RUN pnpm --filter @workspace/campaign-studio run build
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@workspace/api-server", "run", "start"]
