FROM node:22.23.1-bookworm-slim

ENV NODE_ENV=production

WORKDIR /app

# libreoffice-convert is a Node wrapper; it does not ship the soffice binary.
# Carlito and Caladea preserve the layout of templates that use Calibri/Cambria.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        fonts-crosextra-caladea \
        fonts-crosextra-carlito \
        fonts-dejavu-core \
        fonts-liberation \
        libreoffice-writer \
        tini \
    && rm -rf /var/lib/apt/lists/* \
    && command -v soffice \
    && soffice --version

COPY package.json package-lock.json ./

# Puppeteer is not used by the DeepSeek resume worker. Avoid downloading a
# second browser into this image; configure a browser explicitly if those
# legacy browser-automation services are enabled later.
RUN PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev --no-audit --no-fund

COPY --chown=node:node . .

RUN mkdir -p generated-resumes \
    && chown -R node:node generated-resumes

USER node

EXPOSE 5001

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
