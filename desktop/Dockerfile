FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates chromium curl dbus-x11 fonts-liberation git imagemagick procps python3 \
    tigervnc-standalone-server xauth xdotool xfce4 xterm \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 --shell /bin/bash marion \
    && install -d -o marion -g marion /workspace /workspace/profiles /share

COPY start.sh /usr/local/bin/start-desktop
ENV DISPLAY=:0 HOME=/home/marion
LABEL org.opencontainers.image.title="Marion Agent Linux computer"
USER marion
WORKDIR /workspace
ENTRYPOINT ["/bin/bash", "/usr/local/bin/start-desktop"]
