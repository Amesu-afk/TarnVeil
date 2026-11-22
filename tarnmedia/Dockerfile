# Build
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/tarnmedia ./cmd/tarnmedia

# Run
FROM alpine:3.20
RUN adduser -D -u 10001 tarnmedia
COPY --from=build /out/tarnmedia /usr/local/bin/tarnmedia
USER tarnmedia

# Public signaling on 8088. Media travels over ONE UDP port (42000 by default,
# see TARNMEDIA_UDP_PORT) through the ICE multiplexer, and the control API stays
# on loopback, so run with --network host: see the Docker section of the README.
EXPOSE 8088 42000/udp

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8088/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/tarnmedia"]
