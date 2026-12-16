# Two-stage production Dockerfile for CIVIL-LEX RAG Python service
FROM python:3.11.11-slim AS builder

ARG TORCH_VARIANT=cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt ./
RUN if [ "$TORCH_VARIANT" = "cuda" ]; then \
        pip install --no-cache-dir "torch>=2.0.0" \
        && pip install --no-cache-dir -r requirements.txt; \
    else \
        pip install --no-cache-dir "torch>=2.0.0" --index-url https://download.pytorch.org/whl/cpu \
        && pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt; \
    fi

FROM python:3.11.11-slim AS runner

LABEL org.opencontainers.image.source="https://github.com/rencelibrando/civilex-thesis" \
      org.opencontainers.image.description="CIVIL-LEX Python RAG Service"

ARG TORCH_VARIANT=cpu

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    HF_HOME=/data/hf_cache \
    HF_HUB_DISABLE_PROGRESS_BARS=1 \
    TQDM_DISABLE=1 \
    TOKENIZERS_PARALLELISM=false \
    OMP_NUM_THREADS=4 \
    MKL_NUM_THREADS=4 \
    TORCH_NUM_THREADS=4 \
    EMBEDDING_DEVICE=${TORCH_VARIANT}

RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        libpq5 \
        libgomp1 \
        curl \
        tesseract-ocr; \
    rm -rf /var/lib/apt/lists/*; \
    useradd --create-home --uid 10001 appuser; \
    mkdir -p /data/hf_cache /app; \
    chown -R appuser:appuser /data/hf_cache /app

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY --chown=appuser:appuser . .

USER appuser
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=5 \
    CMD curl -fsS http://127.0.0.1:8000/health || exit 1

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
