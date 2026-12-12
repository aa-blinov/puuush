FROM node:22-alpine

# No dependencies: the server runs on bare node:http, npm install is not needed.
WORKDIR /app
COPY index.js ./

# The config with the key and the directory with the files are mounted from
# outside, they do not get into the image.
ENV PUUUSH_CONFIG=/srv/puuush-server/config.json
RUN mkdir -p /srv/media && chown node:node /srv/media

USER node
EXPOSE 8099

# Port 8099 is hardcoded. If you change port in config.json, the health check
# starts to lie.
HEALTHCHECK --interval=30s --timeout=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:8099/v1/health || exit 1

CMD ["node", "index.js"]
