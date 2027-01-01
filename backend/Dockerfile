# ---------------------------------------------------------------------------
# Stage 1: Build React + TypeScript + Vite static bundle (no Node in prod)
# ---------------------------------------------------------------------------
FROM node:24-alpine AS frontend-build

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Slim Python runtime (FastAPI + Uvicorn 1 worker + FastMCP)
# ---------------------------------------------------------------------------
FROM python:3.13-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CADENCE_STATIC_DIR=/app/static \
    CADENCE_DB_PATH=/data/cadence.db

WORKDIR /app

# Install Python dependencies before copying source so code edits hit cache
COPY backend/pyproject.toml /app/backend/pyproject.toml
RUN --mount=type=cache,target=/root/.cache/pip \
    mkdir -p /app/backend/src/cadence && \
    touch /app/backend/src/cadence/__init__.py && \
    pip install /app/backend && \
    rm -rf /app/backend/src

COPY backend/src /app/backend/src

RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-deps /app/backend && \
    groupadd --system --gid 1001 cadence && \
    useradd --system --uid 1001 --gid cadence --home /app cadence && \
    mkdir -p /data && \
    chown -R cadence:cadence /app /data

COPY --from=frontend-build --chown=cadence:cadence /build/frontend/dist /app/static
COPY --from=frontend-build --chown=cadence:cadence /build/frontend/package.json /app/frontend/package.json

USER cadence

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=15s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)" || exit 1

CMD ["uvicorn", "cadence.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
