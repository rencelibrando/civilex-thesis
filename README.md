# CIVIL-LEX: AI-Powered Philippine Civil Law Legal Assistant & RAG System

[![Model on Hugging Face](https://img.shields.io/badge/Hugging%20Face-civilex--gemma--4--e4b-blue)](https://huggingface.co/renzzyyy1028/civilex-gemma-4-e4b)
[![Dataset on Hugging Face](https://img.shields.io/badge/Dataset-civil--code--phil-green)](https://huggingface.co/datasets/renzzyyy1028/civil-code-phil)

An enterprise-grade, retrieval-augmented generation (RAG) system specialized in the **Civil Code of the Philippines (Republic Act No. 386)**, the **Family Code of the Philippines (Executive Order No. 209)**, and Philippine Supreme Court jurisprudence.

The platform combines a bilingual Next.js client, an Express API gateway, a FastAPI neuro-symbolic RAG microservice, a Supabase PostgreSQL vector database, and a private ZeroTier mesh network for local LLM inference.

---

## 1. System Architecture

CIVIL-LEX uses a distributed microservice topology designed for low-latency streaming, memory-constrained GPU inference, and strict statutory verification.

```mermaid
flowchart TD
    Client["Client Browser / Mobile<br/>(Next.js 16 App Router)"]
    
    subgraph HostServer ["Host Machine (Linux / Fedora)"]
        Tunnel["Azure Dev Tunnel / Cloudflare<br/>(Optional Remote Ingress)"]
        Gateway["API Gateway (:4000)<br/>Node.js Express 5"]
        PyRAG["RAG Microservice (:8000)<br/>Python FastAPI"]
        SupaDB[("Supabase PostgreSQL (:54322)<br/>pgvector + FTS + HNSW")]
        SupaStorage["Supabase Storage (:54321)<br/>Documents & Avatars"]
    end
    
    subgraph InferenceHost ["Inference Node (Dedicated GPU Machine)"]
        ZeroTier["ZeroTier Virtual Mesh<br/>"]
        LMStudio["LM Studio Server<br/>(Gemma 4 E4B Fine-Tuned GGUF)"]
    end
    
    subgraph CloudStorage ["Cloudflare R2 Object Storage"]
        R2["Disaster Recovery Bucket<br/>(s3://civilex-db-backups)"]
    end

    Client -->|"HTTP / SSE (:3000)"| Gateway
    Tunnel -.->|"Public HTTPS Forward"| Gateway
    Gateway -->|"Reverse Proxy /api/chat"| PyRAG
    Gateway -->|"Direct Pool pg.Pool (:54322)"| SupaDB
    Gateway -->|"Storage Proxy"| SupaStorage
    PyRAG -->|"pgvector Cosine & FTS"| SupaDB
    PyRAG -->|"Encrypted SD-WAN"| ZeroTier
    ZeroTier --> LMStudio
    HostServer -->|"Automated Backup Script"| R2
```

### Component Breakdown

| Tier | Technology | Port | Responsibilities |
| :--- | :--- | :--- | :--- |
| **Frontend** | Next.js 16 (React 19, TypeScript, TailwindCSS) | `3000` | Real-time SSE chat streaming, document upload interface, statutory explorer (`/civil-code`), interactive ambiguity prompts, and legal analytics display. |
| **API Gateway** | Node.js (Express 5, ESM) | `4000` | JWT verification (Supabase Auth), reverse proxying to Python (`/search`, `/cancel`), database connection pooling (`pg.Pool({ max: 25 })`), user presence, and session management. |
| **RAG Microservice** | Python 3.11+ (FastAPI, Uvicorn) | `8000` | Query intent classification (`DomainRouter`), dense retrieval (`intfloat/multilingual-e5-base`), sparse full-text search (`tsvector`), Reciprocal Rank Fusion (`RRF k=60`), statutory companion graph expansion, neuro-symbolic NLI verification, and single-slot FIFO GPU queue management. |
| **Database & Storage** | Supabase PostgreSQL 17 | `54322` / `54321` | Vector store with HNSW index (`pgvector`), GIN full-text index, user chat history, document metadata, and object storage for physical legal PDFs. |
| **LLM Inference** | Gemma 4 E4B (Fine-Tuned GGUF) via LM Studio | `1234` | Private on-premise inference hosted over an encrypted ZeroTier software-defined network, eliminating external API dependencies and preserving legal data privacy. |
| **Backup & DR** | Cloudflare R2 | S3 API | Automated offsite disaster recovery storing compressed database schema, vector embeddings, and physical storage files. |

---

## 2. Infrastructure Setup & Network Topology

### ZeroTier Encrypted Private Mesh
The Python RAG microservice and the GPU inference server communicate over a private ZeroTier Layer-2 virtual network. This isolates model inference traffic from the public internet without requiring port forwarding or public IP exposure.

```bash
# Verify ZeroTier daemon status on the Linux host
sudo zerotier-cli status

# Verify network attachment and assigned IP (10.57.24.x)
sudo zerotier-cli listnetworks

# Verify socket connectivity to LM Studio on the inference host
nc -zv 10.57.24.131 1234
curl -s http://10.57.24.131:1234/v1/models
```

### Local Supabase Database Engine
Database services run via the Supabase CLI in Docker containers. Non-essential background services (such as Realtime and Edge Runtime) are disabled in `supabase/config.toml` to minimize memory footprint on development machines.

Key database extensions enabled:
- `vector`: 768-dimensional dense vector embeddings with HNSW cosine distance (`vector_cosine_ops`).
- `pg_trgm`: Trigram fuzzy text matching for statutory articles and titles.
- `uuid-ossp`: Canonical UUIDv4 generation for sessions and document chunks.

```bash
# Start database and storage containers
npx supabase start

# Check status and port mappings
npx supabase status
```

---

## 3. DevOps & Automation Scripts

The repository includes automation scripts in `/scripts` and the project root to streamline deployment, monitoring, testing, and backups.

### 3.1 Process Orchestration (`start.sh`)
Root service manager for development and server environments:
- Cleans orphaned ports (`3000`, `4000`, `8000`) using `lsof`, `fuser`, and `ss`.
- Launches a 5-pane `tmux` console displaying Next.js, Node.js Gateway, Python RAG, Azure Dev Tunnel, and an interactive process controller.
- Features automatic log rotation (prunes when logs exceed 25 MB) and real-time colorized log streaming.

```bash
# Start all microservices in a balanced tmux grid
./start.sh -t

# Start all microservices as background daemons
./start.sh

# Display live service PID and port statuses
./start.sh -s

# Stop all microservices and release ports
./start.sh -k
```

### 3.2 Automated Disaster Recovery (`scripts/backup-to-r2.sh`)
Production-grade backup automation targeting Cloudflare R2:
- Exports full PostgreSQL database schema (`supabase_schema.sql`).
- Exports all records, table rows, and vector embeddings (`supabase_data.sql`).
- Packages physical legal documents and avatars from the Supabase Storage container (`supabase_storage_backup.tar.gz`).
- Compresses dumps using `gzip` (shrinking 4.9 GB to ~1.7 GB).
- Uploads timestamped archives to Cloudflare R2 via AWS CLI.
- Automatically executes an offsite retention policy: keeps the 2 most recent backups and prunes older archives to prevent exceeding the 10 GB free tier.
- Cleans up older local backup directories to preserve host disk space.

```bash
# Execute automated backup pipeline
./scripts/backup-to-r2.sh

# List available backups in Cloudflare R2
aws s3 ls s3://civilex-db-backups/ --profile r2
```

### 3.3 Live Telemetry Monitor (`scripts/system_monitor.sh`)
Terminal dashboard monitoring host hardware and application concurrency:
- Host hardware metrics: CPU load per core, memory consumption, swap utilization, and disk I/O.
- Live LLM concurrency queue: Tracks active, waiting, and completed RAG requests through `QueryQueueManager`.
- Real-time active user presence and session states.

```bash
./scripts/system_monitor.sh
```

### 3.4 Concurrency Stress Testing
- `scripts/k6-stress-test.js`: High-concurrency k6 script benchmarking throughput and latency under concurrent query loads.
- `scripts/node-stress-test.mjs`: Node.js multi-client stress harness testing queue stability and database connection pool saturation.
- `scripts/inject-users.mjs` / `scripts/cleanup-users.mjs`: Automated mock user generators for benchmarking user presence telemetry.

---

## 4. Production Self-Hosting & Infrastructure Architecture

While local development runs directly from source via `./start.sh` and `npx supabase start`, production runs as a locked-down set of prebuilt containers on a bare-metal Linux home server.

### How Updates Ship (Registry-Only CI/CD)
- **Server Specs:** Bare-metal **Fedora Linux 45** (`x86_64`, 12 CPU threads, 31 GiB RAM, SELinux `Enforcing`), with the OS on an SSD and persistent data/backups on a `btrfs` HDD.
- **Build Once, Pull Everywhere (`.github/workflows/deploy-homeserver.yml`):**
  - Instead of keeping source code or building heavy Python/Node images on the home server, GitHub Actions detects which tier changed (`civilex-frontend`, `civilex-backend-node`, or `civilex-rag-api`), builds only those images, and pushes them to GitHub Container Registry (`ghcr.io`) tagged `:latest` and `:sha-<7chars>`.
  - To deploy (or roll back to an earlier `sha-` tag via `workflow_dispatch`), CI copies only `docker-compose.prod.yml` and `.env.prod.example` over SSH (or Cloudflare Access SSH) into `/opt/civilex`, pulls the images, restarts unhealthy/updated containers, waits for healthchecks, and records the release in `.deploy_history`. All real secrets stay on the host in `.env.prod`.

### Production Architecture

At a high level, public web traffic enters through an encrypted Cloudflare Tunnel, hits the frontend and Node API gateway, and delegates AI retrieval/generation to **VectraForge's backend (`vf-backend:4000`)** while keeping databases and GPU inference completely private:

```mermaid
flowchart LR
    Clients["Public Users (HTTPS)"] -->|"Encrypted Tunnel"| CF["Cloudflare Tunnel (cloudflared on edge-net)"]

    subgraph BareMetal["Fedora 45 Home Server (SELinux Enforcing)"]
        subgraph EdgeNet["Shared Ingress Network: edge-net"]
            CF
            FE["civilex-frontend (:3000)"]
            BE["civilex-backend (:4000)"]
            VF["VectraForge Backend (vf-backend:4000 / RAG Pipeline)"]
            BE -->|"VECTRAFORGE_API_URL (/v1 RAG & Ingestion)"| VF
        end

        subgraph InternalNet["Private App Network: civilex-internal"]
            FE -->|"BACKEND_URL"| BE
            BE -->|"RAG_SERVICE_URL (Utilities / Fallback)"| RAG["civilex-rag-api (:8000)"]
        end

        subgraph SupaNet["Database Network: civilex-supabase_default"]
            Supa["Self-Hosted Supabase (Kong, Auth, Postgres/pgvector, Storage)"]
        end

        BE --> Supa
        RAG --> Supa

        subgraph Ops["Monitoring & Backups"]
            Monitor["Beszel, Uptime Kuma & Dozzle"]
            Backup["Automated DB + Storage Backups"]
        end
    end

    VF -->|"VectraForge RAG Engine -> ZeroTier VPN"| GPU["Dedicated GPU PC (LM Studio / Gemma 4)"]
    RAG -.->|"Fallback Inference (ZeroTier)"| GPU
    Admin["Private Admin / SSH"] -->|"ZeroTier Mesh VPN"| BareMetal
    Backup -->|"Offsite Sync"| DR["MinIO / Cloudflare R2"]
```

### Container Hardening & Resource Limits

Every service in [`docker-compose.prod.yml`](./docker-compose.prod.yml) is sandboxed so a single noisy or compromised container cannot take over the host or exhaust disk/RAM:

- **Immutable App Filesystems:** `civilex-frontend` and `civilex-backend` run with `read_only: true`, meaning they cannot alter their own files at runtime. Temporary writes go to small in-memory `tmpfs` mounts marked `noexec,nosuid` so stray scripts cannot execute. (`civilex-rag-api` mounts a persistent `hf_cache:/data/hf_cache` volume for embedding weights.)
- **Minimal Privileges & Bounded Logs:** All containers set `security_opt: [no-new-privileges:true]`, `init: true` for clean process reaping, graceful shutdown timers (`stop_grace_period`), and `json-file` log rotation (`10m` × `3` files) so logs never fill the drive.
- **Healthcheck Startup Order:** `civilex-backend` waits for `civilex-rag-api` to report healthy, and `civilex-frontend` waits for `civilex-backend` to report healthy before receiving traffic.

| Service | Writeable Storage | Graceful Stop | CPU / RAM Cap (Reserved) | Healthcheck & Startup |
| :--- | :--- | :--- | :--- | :--- |
| **`civilex-frontend`** | `tmpfs`: `/tmp` (`256m`), `/app/.next/cache` (`128m`, `uid=1001`) | `20s` | `1.0` CPU / `512M` (`128M` res.) | `:3000/api/health`; waits for `civilex-backend` |
| **`civilex-backend`** | `tmpfs`: `/tmp` (`512m`), `/app/uploads` (`128m`, `uid=1000`) | `30s` | `1.5` CPU / `512M` (`128M` res.) | `:4000/health`; waits for `civilex-rag-api` |
| **`civilex-rag-api`** | Volume: `hf_cache:/data/hf_cache` | `30s` | `4.0` CPU / `3G` (`1G` res.) | `:8000/health` (`120s` start grace); pins `OMP/MKL/TORCH_NUM_THREADS=4` |

### Zero-Trust Ingress & Network Isolation
- **No Router Port Forwarding:** Zero container `ports:` are published to the host, so nothing listens directly on the home IP or LAN.
- **Need-to-Know Networks:**
  - `edge-net` connects only the entrypoints (`civilex-frontend` and `civilex-backend`) to `cloudflared` (`https://<civilex-domain>`), and lets `civilex-backend` talk internally to VectraForge's `vf-backend:4000` for the RAG pipeline.
  - `civilex-rag-api` never touches `edge-net`—it lives strictly on `civilex-internal` and `civilex-supabase_default`.
  - GPU inference (`http://<gpu-node-zt-ip>:1234/v1`) and admin SSH run over an encrypted **ZeroTier** private mesh rather than the public internet.

### Hands-Off Boot, Monitoring & Disaster Recovery
- **Ordered Boot & Shutdown (`homelab-stacks.service`):** A `systemd` service waits for storage mounts, starts the self-hosted Supabase stack first (`docker compose up -d --wait`), lets it settle, and then brings up the app stack—tearing everything down cleanly in reverse order on reboot.
- **Monitoring & Cleanup:** **Beszel** tracks CPU/RAM/disk health, **Uptime Kuma** checks endpoint availability, **Dozzle** streams live container logs, and CI automatically prunes stale images (`until=24h`) after each deploy.
- **Offsite Backups:** `scripts/backup-to-r2.sh` compresses PostgreSQL dumps and Supabase Storage files and uploads snapshots to **MinIO / Cloudflare R2** with automatic retention pruning.

---
