ARG FRONTEND_BASE_IMAGE=nginxinc/nginx-unprivileged:stable-alpine
FROM ${FRONTEND_BASE_IMAGE}

# The image ships a hook that runs `apk manifest nginx` before every startup.
# Our config already declares both IPv4 and IPv6 listeners, so the hook can
# only detect a modified config and adds avoidable startup latency.
USER root
RUN rm -f /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh
USER 101

COPY --chown=101:101 nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=101:101 site/ /usr/share/nginx/html/

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O - http://127.0.0.1:8080/healthz >/dev/null || exit 1
