# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Production stage
FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --production

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.js ./prisma.config.js

RUN npx prisma generate

# Listen on all interfaces inside the container (app default is loopback)
ENV HOST=0.0.0.0

# Expose port
EXPOSE 3001

# Start command (includes migration)
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/app.js"]
