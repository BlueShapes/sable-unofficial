# Tauri Linux desktop build baseline.
#
# Ubuntu 22.04 (jammy) matches Zorin OS 17 and Linux Mint 21 and provides
# WebKitGTK 4.1, which Tauri v2 requires. Building on a newer base would
# raise the minimum glibc version and break those distributions, so Linux
# release builds use this image. Install with:
#
#   docker build -f packaging/docker/tauri-linux/Dockerfile -t sable-tauri-linux .
#   docker run --rm -v "$PWD:/src" sable-tauri-linux pnpm tauri build

FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive \
    PATH="/root/.cargo/bin:${PATH}"

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      build-essential \
      ca-certificates \
      curl \
      file \
      git \
      libappindicator3-dev \
      libayatana-appindicator3-dev \
      librsvg2-dev \
      libpipewire-0.3-dev \
      libssl-dev \
      libwebkit2gtk-4.1-dev \
      libxdo-dev \
      patchelf \
      pkg-config \
      wget \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://deb.nodesource.com/setup_26.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --default-toolchain 1.100.1

WORKDIR /src

CMD ["pnpm", "tauri", "build"]
