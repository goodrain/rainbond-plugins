ARG FRONTEND_BASE_IMAGE=nginxinc/nginx-unprivileged:stable-alpine
FROM ${FRONTEND_BASE_IMAGE}

COPY --chown=101:101 nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=101:101 site/ /usr/share/nginx/html/

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O - http://127.0.0.1:8080/healthz >/dev/null || exit 1
