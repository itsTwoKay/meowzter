# Builds and runs Meowzter Hub in Docker (an alternative to install.sh).
# From the project's root folder:  docker build -f hub/deploy/Dockerfile -t meowzter-hub .
FROM rust:1-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --release -p meowzter-hub

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd --system --home /data meowzter && mkdir /data && chown meowzter /data
COPY --from=build /src/target/release/meowzter-hub /usr/local/bin/meowzter-hub
USER meowzter
ENV HUB_ADDR=0.0.0.0:8080 HUB_DATA=/data
VOLUME /data
EXPOSE 8080
CMD ["meowzter-hub"]
