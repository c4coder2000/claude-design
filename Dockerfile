FROM node:20-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm install

COPY . .

# Installs Chromium plus all required OS-level libraries for headless recording.
RUN npx playwright install --with-deps chromium

ENTRYPOINT ["node", "extract-claude-design-video.js"]
