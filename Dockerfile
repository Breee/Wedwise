# Build stages run on the build machine and cross-compile, so other
# architectures need no emulation.
# Stage 1: Build frontend
FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS frontend
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build Go binary
FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS backend
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=frontend /app/web/dist ./web/dist
ARG TARGETOS TARGETARCH
ARG VERSION=dev
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -ldflags="-s -w -X github.com/Breee/Wedwise/internal/version.Version=$VERSION" -o wedding ./cmd/wedding && mkdir /empty

# Stage 3: Runtime. No shell or package manager, only the binary, CA
# certificates and time zone data.
FROM gcr.io/distroless/static-debian12@sha256:d75cdd72874d4790092fcb1b058493ecf6bb5bf2b2b897045b00ff01d91843f2
COPY --from=backend /app/wedding /app/wedding
COPY --from=backend --chown=1000:1000 /empty /data
COPY --from=backend --chown=1000:1000 /empty /config
WORKDIR /app
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/app/wedding", "healthcheck"]
ENTRYPOINT ["/app/wedding"]
CMD ["serve"]
