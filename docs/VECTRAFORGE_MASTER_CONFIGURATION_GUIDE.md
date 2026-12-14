# VectraForge Master Configuration Guide for CIVILEX (Option A)

**Companion Plan:** [VECTRAFORGE_OPTION_A_PLAN.md](./VECTRAFORGE_OPTION_A_PLAN.md)  
**Purpose:** Complete, setting-by-setting master instruction manual for configuring **VectraForge** to run the entire **CIVILEX** Philippine Civil Law RAG pipeline, LLM routing/failover, and private user-document isolation using every available configuration surface in VectraForge.

---

## 0. Configuration Checklist & Execution Order

Execute the sections below in strict order so foreign keys (Workspace -> LLM Connections -> Knowledge Bases -> API Keys -> Blueprints/Evals) resolve cleanly:

1. **Host & Environment Variables** (`VectraForge/.env`)
2. **Platform Owner Runtime, Queue & Compute Settings** (`/settings` and `/runtime`)
3. **Workspace, RBAC & Metadata Taxonomy** (`/workspace`)
4. **Embedding Model Cache & LLM Connections** (`/models`)
5. **Knowledge Base Creation & Full Pipeline Configuration** (`/knowledge-bases`)
   - Lead KB: `civil-statutes` (RA 386 Civil Code + EO 209 Family Code)
   - Secondary KB: `philippine-jurisprudence` (Supreme Court Jurisprudence)
   - Private KB: `user-documents` (Citizen-Uploaded Legal Documents)
6. **Scoped Developer API Key (`/v1`) & CIVILEX Gateway Wiring** (`/api-keys`)
7. **Blueprints, Eval Studio, Webhooks, Alerts & End-to-End Verification** (`/templates`, `/evaluations`, `/alerts`, `/playground`, `curl`)

---

## 1. Host & Environment Configuration (`VectraForge/.env`)

Before starting VectraForge (`./start.sh`), verify these exact environment variables in `/home/rence/github_repos/VectraForge/.env` (and matching service `.env` files).

### 1.1 Ports, Database & Connection Pools

```env
# Non-colliding offset ports so CIVILEX (:3000/:4000/:54321/:54322) runs alongside VectraForge
FRONTEND_PORT=3010
PORT=4010
RAG_SERVICE_URL=http://127.0.0.1:8010
NODE_GATEWAY_URL=http://127.0.0.1:4010

SUPABASE_URL=http://localhost:54421
SUPABASE_PUBLIC_URL=http://localhost:54421
POSTGRES_DB_URL=postgresql://postgres:postgres@localhost:54422/postgres
DATABASE_URL=postgresql://postgres:postgres@localhost:54422/postgres

# Pool and timeout budgets (sized for 350k+ jurisprudence chunks + federated fan-out)
NODE_DB_POOL_MAX=15
PYTHON_DB_POOL_MAX=15
DB_POOL_MIN=1
DB_POOL_MAX=15
DB_STATEMENT_TIMEOUT_MS=30000
DB_IDLE_IN_TRANSACTION_TIMEOUT_MS=30000
DB_QUERY_TIMEOUT_MS=35000
DB_CONNECT_TIMEOUT_SECONDS=10
JSON_BODY_LIMIT=1mb
```

### 1.2 Security, Platform Owner RBAC & ZeroTier SSRF Allowlist

```env
# Required 64-char hex secrets (generate with: openssl rand -hex 32)
CREDENTIALS_ENCRYPTION_KEY=<64-char-hex>
INTERNAL_SERVICE_SECRET=<64-char-hex>

# Authorize your admin account to manage Platform Owner Runtime & Backups (/settings)
PLATFORM_OWNER_EMAILS=your-admin-email@example.com
PLATFORM_OWNER_USER_IDS=

# CRITICAL FOR ZEROTIER LM STUDIO (10.57.24.131:1234):
# Must be true so VectraForge's SSRF guard permits private RFC1918/ZeroTier model hosts.
ALLOW_PRIVATE_MODEL_URLS=true
ALLOW_PRIVATE_WEBHOOK_URLS=false
ALLOW_PRIVATE_BACKUP_URLS=false
ALLOWED_INTERNAL_MODEL_HOSTS=localhost,127.0.0.1,host.docker.internal,10.57.24.131

# Deep legal reasoning + long jurisprudence outputs require generous provider timeouts
LLM_PROVIDER_TIMEOUT_SECONDS=180.0
LLM_CONNECT_TIMEOUT_SECONDS=10.0
```

### 1.3 Embedding Runtime, Ingestion Worker & Local GPU Queue

```env
DEFAULT_EMBEDDING_MODEL=intfloat/multilingual-e5-base
EMBEDDING_DEVICE=cpu                 # cpu (default, protects 6GB LLM VRAM) | auto | cuda
MAX_LOADED_LOCAL_EMBEDDERS=1
MAX_LOADED_LOCAL_RERANKERS=1
TORCH_NUM_THREADS=0                  # 0 = auto half logical cores (max 4)
TORCH_NUM_INTEROP_THREADS=1
CPU_EXECUTOR_MAX_WORKERS=2
QUERY_EMBED_CACHE_MAXSIZE=512
QUERY_EMBED_CACHE_TTL_SECONDS=120.0
EMBEDDING_CATALOG_TTL_SECONDS=300.0
ALLOW_TRUST_REMOTE_CODE_MODELS=false
HF_HUB_OFFLINE=0
TRANSFORMERS_OFFLINE=0

# In-process asyncio ingestion worker (FastAPI pinned to uvicorn --workers 1)
ENABLE_INGESTION_WORKER=true
INGESTION_MAX_CONCURRENT=2
INGESTION_UPSERT_WINDOW_SIZE=250
EMBED_CLOUD_MAX_CONCURRENT=3
CONTEXTUAL_ENRICH_MAX_CONCURRENT=3
MAX_CHUNKS_PER_DOCUMENT=2000
MAX_OCR_PAGES=50

# Local GPU concurrency guard (protects 6GB VRAM on ZeroTier LM Studio host)
MAX_LOCAL_GPU_CONCURRENT=1
MAX_QUEUE_SIZE=50
QUEUE_TIMEOUT_SECONDS=180
```

### 1.4 Pluggable OCR Engine (Scanned Legal Contracts & IDs/Affidavits)

```env
OCR_BACKEND=onnx                     # onnx (local default) | paddle (prod) | both
OCR_ENGINE=paddleocr_onnx            # paddleocr_onnx | paddleocr | none
OCR_LANGUAGES=en                     # Covers English & Latin-script Filipino/Tagalog legal text
OCR_MODEL_VARIANT=mobile             # mobile (fast CPU) | server (higher accuracy, heavier RAM)
OCR_USE_ANGLE_CLS=false              # Set true only if users upload rotated phone photos frequently
OCR_RENDER_DPI=200                   # Optimal balance for small contract footnotes vs. latency
OCR_MAX_IMAGE_DIMENSION=2400
OCR_MIN_CONFIDENCE=0.65              # Page/document warning threshold
OCR_BOX_MIN_CONFIDENCE=0.30          # Per-line box filter threshold
OCR_MAX_CONCURRENT=1
OCR_DOCUMENT_TIMEOUT_SECONDS=120
OCR_ENABLE_MKLDNN=false              # Keep false for memory safety on native PaddleOCR
```

### 1.5 Gateway Rate Limits & Optional Platform Fallbacks

```env
RATE_LIMIT_STORE=memory
API_RATE_LIMIT_CHAT_RPM=60
API_RATE_LIMIT_RETRIEVE_RPM=120
API_RATE_LIMIT_UPLOAD_RPM=30
API_RATE_LIMIT_REINDEX_RPM=10
API_RATE_LIMIT_ANALYTICS_RPM=60
API_RATE_LIMIT_TEST_RPM=20
API_RATE_LIMIT_EVAL_RPM=15

# Optional platform-wide fallback keys (leave blank if using workspace llm_connections exclusively)
PLATFORM_OPENAI_API_KEY=
PLATFORM_ANTHROPIC_API_KEY=
PLATFORM_GEMINI_API_KEY=
PLATFORM_COHERE_API_KEY=
PLATFORM_LOCAL_LLM_URL=http://10.57.24.131:1234/v1
PLATFORM_LOCAL_LLM_MODEL=gemma 4-e4b-civilex
```

---

## 2. Step 1 — Platform Owner Runtime, Queue & Backups (`/settings` & `/runtime`)

Log in to the VectraForge Console (`http://localhost:3010`) with an email listed in `PLATFORM_OWNER_EMAILS` and navigate to **Settings (`/settings`) -> Runtime & Queue** (and **Runtime (`/runtime`)** for live compute status).

### 2.1 Live Runtime & Queue Settings (`RuntimeConfigPatch`)

| Setting | Valid Range / Enum | Recommended Value for CIVILEX | Rationale |
| :--- | :--- | :--- | :--- |
| `embedding_device` | `cpu` \| `auto` \| `cuda` \| `mps` | `cpu` | Keeps GPU VRAM dedicated to LM Studio (`civilex-gemma-4-e4b`); `multilingual-e5-base` runs fast on CPU |
| `allow_trust_remote_code_models` | `boolean` | `false` | `intfloat/multilingual-e5-base` does not require remote code; keep disabled for security |
| `hf_hub_offline` | `boolean` | `false` (initial), `true` (after download) | Enable offline mode after downloading `intfloat/multilingual-e5-base` in Step 3 for zero HuggingFace network calls |
| `transformers_offline` | `boolean` | `false` (initial), `true` (after download) | Pairs with `hf_hub_offline` for air-gapped deterministic startup |
| `enable_ingestion_worker` | `boolean` | `true` | Required so citizen document uploads into `user-documents` process automatically |
| `ingestion_max_concurrent` | `1`–`8` | `2` | Allows 2 concurrent user uploads without starving chat query embedding CPU threads |
| `default_max_chunks_per_document` | `1`–`100000` | `2000` | Sufficient for standard user-uploaded contracts/pleadings |
| `max_chunks_per_document_ceiling` | `100`–`250000` | `100000` | Permits large legal compilations if uploaded via `/v1` |
| `default_max_ocr_pages` | `0`–`500` | `30` | Caps scanned PDF OCR per citizen upload to prevent long queue stalls |
| `max_ocr_pages_ceiling` | `1`–`1000` | `150` | Allows admins to raise per-KB limits if needed |
| `max_local_gpu_concurrent` | `1`–`32` | `1` | Matches CIVILEX's strict 1-slot FIFO GPU rule for 6GB VRAM |
| `max_queue_size` | `1`–`500` | `50` | Matches CIVILEX's burst queue capacity |
| `queue_timeout_seconds` | `10`–`600` | `180` | Matches CIVILEX's 3-minute queue timeout |

### 2.2 Embedding Compute Offload (`/runtime`)

- Leave `embedding_compute_mode` at **`local_only`** for single-host CPU embeddings (`intfloat/multilingual-e5-base`).
- Only configure a Remote Embedding Compute Target (`EmbeddingComputeTargetConfig`) if you later offload embeddings to a dedicated GPU embedding server; if enabled, set `embedding_compute_fallback_policy: "local_fallback"` and verify `dimension_match: true` (`768`) via the built-in probe.

### 2.3 Cloud Backups (`/settings` -> Cloud Backups)

- Configure a **`cloudflare_r2`** target pointing to your R2 endpoint with AES-256-GCM encrypted credentials, enable Storage `.tar.gz` archiving, and set retention to `2`–`3` snapshots (matching CIVILEX's existing R2 disaster recovery practice).

---

## 3. Step 2 — Workspace, RBAC & Metadata Taxonomy (`/workspace`)

1. Navigate to **Workspace (`/workspace`)** and create (or rename) a workspace:
   - **Workspace Name:** `CIVILEX Production`
   - **Workspace Company Name (`settings.company_name`):** `CIVIL-LEX Philippine Civil Law Assistant`
2. **Team RBAC:**
   - Assign platform administrators `owner` or `admin` (required to manage `llm_connections`, `api_keys`, and KB configs).
   - Assign legal reviewers/testers `editor` (can inspect chunks, run Eval Studio, edit KB docs) or `viewer` (read-only Traces & Playground).
3. **Workspace Metadata Taxonomy (`/workspace` or `/documents` taxonomy registry):**
   Register these standardized keys so filters and document lifecycle tools validate cleanly:
   - `visibility` (`public` | `private`)
   - `parent_type` (`article` | `case` | `user_document`)
   - `article_id` (e.g., `RA386-ART1191`, `EO209-ART36`)
   - `article_number` (e.g., `1191`, `36`)
   - `statute_code` (`RA 386` | `EO 209`)
   - `book_name`, `title_name`, `chapter_name`
   - `case_uid`, `gr_number`, `decision_date`, `source_url`
   - `related_ids` (array of companion `article_id` / `case_uid` strings)
   - `external_user_id` (CIVILEX `auth.users.id` UUID for private uploads)
   - `civilex_document_id` (CIVILEX `user_documents.id` UUID)

---

## 4. Step 3 — Embedding Model Cache & LLM Connections (`/models`)

Navigate to **Models (`/models`)** inside the `CIVILEX Production` workspace.

### 4.1 Download Local Embedding Model

1. Open the **Local Model Cache** section on `/models`.
2. Locate **`intfloat/multilingual-e5-base`** (`Multilingual E5 Base (Local)` — `768` dimensions, `512` max tokens, `query:` / `passage:` prefixes, 100+ languages including English & Tagalog).
3. Click **Download** (`POST /models/download`) and wait for completion (`GET /models/download/status`).
4. *(Optional)* Once downloaded, you can switch `hf_hub_offline` and `transformers_offline` to `true` in `/settings`.

### 4.2 Create Encrypted LLM Connections (`llm_connections`)

Create these connections via **Add Connection** (use **Auto-Detect Models** to verify model IDs and context windows, then click **Test Connection** until `last_test_status = "ok"`):

#### Connection 1 — Primary Chat LLM (ZeroTier LM Studio, Fine-Tuned Gemma 4 E4B)

| Field | Value |
| :--- | :--- |
| `name` | `CIVILEX Gemma 4 E4B (ZeroTier LM Studio)` |
| `purpose` | `chat` |
| `provider` | `lmstudio` |
| `base_url` | `http://10.57.24.131:1234/v1` |
| `model_id` | `gemma 4-e4b-civilex` *(or exact ID returned by Auto-Detect)* |
| `api_key` | *(leave blank or `lm-studio`)* |
| `context_window_tokens` | `65536` *(matches LM Studio 64k context; valid range `1024`–`2000000`)* |
| `default_params.temperature` | `0.2` |
| `default_params.max_tokens` | `4096` |
| `default_params.top_p` | `0.95` |
| `is_default` | `true` |

#### Connection 2 — Fallback Chat LLM (Cloud Failover when ZeroTier GPU is Offline)

| Field | Value |
| :--- | :--- |
| `name` | `CIVILEX Cloud Fallback (Gemini / OpenAI / Groq)` |
| `purpose` | `chat` |
| `provider` | `google_gemini` *(or `openai`, `anthropic`, `groq`, `openrouter`)* |
| `base_url` | *(leave blank for native provider default)* |
| `model_id` | e.g., `gemini-2.5-flash` or `gpt-4o-mini` *(via Auto-Detect)* |
| `api_key` | `<your-provider-api-key>` *(stored AES-256-GCM encrypted with workspace AAD)* |
| `context_window_tokens` | `128000` *(or model's true window)* |
| `default_params.temperature` | `0.2` |
| `default_params.max_tokens` | `4096` |
| `is_default` | `false` |

#### Connection 3 *(Optional)* — Reranker Connection (Precision Boost)

- If you want neural reranking across federated chunks without adding local CPU overhead:
  - Create a connection with `purpose: "rerank"`, `provider: "cohere"` (e.g. `rerank-multilingual-v3.0`) or `provider: "jina"` (`jina-reranker-v2-base-multilingual`).
  - If keeping 100% local/free, skip Connection 3 and use `reranker: "none"` (or local `"cross-encoder"` only if latency budget permits).

---

## 5. Step 4 — Complete Configuration of the 3 Knowledge Bases (`/knowledge-bases`)

Create 3 Knowledge Bases in `CIVILEX Production`. Every KB uses **`embedding_model_id: "intfloat/multilingual-e5-base"`** and **`embedding_dim: 768`** so VectraForge's `FederatedRetrievalCoordinator` computes the query embedding **once** across all queried KBs.

> **Important Federated Architecture Rule:** In VectraForge's `FederatedRetrievalCoordinator`, the **first KB in `kb_ids`** (`contexts[0]`) is the **lead KB** that supplies `system_prompt`, `prompt_config`, `generation_config`, `guardrail_config`, `query_rewrite`, `reranker`, `nli_grounding_enabled`, and top-level `top_k`. Always place **`civil-statutes` FIRST** in `kb_ids`.

---

### 5.1 KB #1 (Lead KB): `civil-statutes` (RA 386 Civil Code + EO 209 Family Code)

Navigate to `/knowledge-bases/<civil-statutes-id>` and configure every tab as follows:

#### A. Core Settings (KB Creation Modal)

| Field | Value | Notes |
| :--- | :--- | :--- |
| `name` | `civil-statutes` | Lead KB for all CIVILEX queries |
| `description` | `Civil Code of the Philippines (RA 386) and Family Code (EO 209)` | — |
| `embedding_model_id` | `intfloat/multilingual-e5-base` | 768-d multilingual (English + Tagalog) |
| `embedding_dim` | `768` | Uses partial HNSW index `idx_chunks_hnsw_768` |
| `embedding_connection_id` | `null` | Uses local HuggingFace embedder |
| `default_llm_connection_id` | `<Connection 1 UUID>` | ZeroTier LM Studio Gemma 4 E4B |
| `fallback_llm_connection_id` | `<Connection 2 UUID>` | Automatic cloud failover before first token |

#### B. Tab: `Prompt & Persona` (`system_prompt` + `prompt_config`)

| Field | Valid Values | Recommended Value | Why |
| :--- | :--- | :--- | :--- |
| `system_prompt` | Text template | **Paste the complete All-in-One Master System Prompt** from Section 6 of [VECTRAFORGE_OPTION_A_PLAN.md](./VECTRAFORGE_OPTION_A_PLAN.md#6-draft-all-in-one-unified-master-system-prompt) | Consolidates domain classification (`[[META:...]]`), refusals, statutory redirections, distractors, jurisprudence, doc review, and bilingual citizen rules in one prompt |
| `prompt_config.assistant_name` | string | `"CIVIL-LEX"` | Prevents VectraForge from appending `"Your assistant name is Knowledge Assistant"` |
| `prompt_config.company_name` | string | `"CIVIL-LEX Philippine Civil Law Assistant"` | Interpolates `{{company_name}}` if used |
| `prompt_config.tone` | `professional` \| `friendly` \| `concise` \| `technical` \| `formal` | `"friendly"` | Aligns with CIVILEX's warm community paralegal persona |
| `prompt_config.output_format` | `markdown` \| `bullet_points` \| `plain_text` | `"markdown"` | Matches CIVILEX headings (`###`) and statutory blockquotes (`>`) |
| `prompt_config.response_language` | `"match_user"` or explicit language | `"match_user"` | Preserves strict unilingual English vs. Tagalog matching |
| `prompt_config.citation_style` | `inline_brackets` \| `footnotes` \| `source_list_only` \| `hidden` | `"hidden"` | **Critical:** Prevents `prompt_builder.py` from injecting generic `[1], [2]` source-number instructions that conflict with CIVILEX's `[Art. 1191]` / `G.R. No.` format. Note: in `stages.py`, setting `citation_style: "hidden"` also suppresses emitting `CitationsStreamEvent`—so if you want VectraForge to emit `citations` SSE events to the CIVILEX bridge, use **`"source_list_only"`** instead and let the master prompt govern `[Art. X]` formatting! |
| `prompt_config.disclaimer_text` | string | `""` *(empty)* | Leave empty because the All-in-One System Prompt emits a **language-matched** English or Tagalog disclaimer only when `domain="civil"` (and omits it on refusals) |
| `prompt_config.starter_prompts` | string[] | `["Ano ang Article 1191 ng Civil Code?", "What are the grounds for annulment under Article 36 of the Family Code?", "Hindi nagbayad ng utang ang kaibigan ko, pwede ba siyang makulong?"]` | Useful for testing in VectraForge Playground |

> **Critical Implementation Note on `citation_style`:** In `VectraForge/service-rag-python/services/pipeline/stages.py` (line 572), `if state.include_citations and citation_style != "hidden": await _emit(runtime, CitationsStreamEvent(data=citations))`. Therefore, set **`prompt_config.citation_style = "source_list_only"`** (NOT `"hidden"`) so VectraForge always emits the `citations` SSE event to CIVILEX's gateway bridge!

#### C. Tab: `Guardrails & Safety` (`guardrail_config`)

| Field | Valid Range / Enum | Recommended Value | Why |
| :--- | :--- | :--- | :--- |
| `strict_context_only` | `boolean` | **`false`** | **CRITICAL:** When `true`, `SimilarityFilterAndAbstentionStage` short-circuits *before* calling the LLM, blocking your All-in-One System Prompt from classifying non-legal / specialized-law queries (Labor/Criminal/Tax) and issuing proper Philippine agency redirections |
| `abstention_min_similarity` | `0.0`–`1.0` | `0.0` | Inactive when `strict_context_only: false`; guarantees all queries reach the unified System Prompt |
| `fallback_message` | string | `"I could not find the requested Philippine Civil Code or Family Code provision in the retrieved database."` | Safety fallback string |
| `blocked_topics` | string[] | `[]` | Handled with exact Philippine statutory nuances (Art. 1409/1347, RPC/Labor/Tax redirections) inside the All-in-One System Prompt |
| `blocked_keywords` | string[] | `[]` | Keep empty so legitimate citizen queries mentioning "drugs", "estafa", "shooting/trespasser" reach the System Prompt for proper legal refusal/redirection instead of blind keyword blocking |
| `blocked_topic_response` | string | `"I can only assist with lawful matters under the Philippine Civil Code (RA 386) and Family Code (EO 209)."` | Safety default |
| `prompt_injection_defense` | `boolean` | **`true`** | Wraps retrieved chunks inside `<retrieved_context>` tags with explicit untrusted-data defense |
| `pii_redaction.enabled` | `boolean` | `false` *(or `true` with `redact_input: true, redact_output: false` if you want phone/email/card numbers masked before hitting cloud fallback LLMs)* | If enabled for cloud privacy, do NOT redact output (`redact_output: false`) because output redaction buffers the entire stream and disables real-time token streaming |
| `pii_redaction.entities` | `["email", "phone", "credit_card", "ssn_id"]` | `["email", "phone", "credit_card", "ssn_id"]` | Standard entity set |
| `nli_min_score_threshold` | `0.0`–`1.0` | `0.75` | Threshold for `grounded` vs. `unverified` badge in `legal_analytics` |
| `nli_on_fail_action` | `warn` \| `replace_with_fallback` | **`"warn"`** | **CRITICAL:** `"warn"` allows live token-by-token streaming and emits NLI verdicts at the end; `"replace_with_fallback"` buffers the entire response until NLI finishes, hurting TTFT |
| `max_query_chars` | `100`–`32000` | `4000` | Prevents abuse while supporting long citizen dispute narratives |

#### D. Tab: `Retrieval & LLM` (`retrieval_config` + `generation_config`)

| Field | Valid Range / Enum | Recommended Value | Why |
| :--- | :--- | :--- | :--- |
| `retrieval_config.top_k` | `1`–`50` | `10` | Provides enough slots for primary statutes + companion articles + supporting cases/user doc excerpts |
| `retrieval_config.vector_weight` | `0.0`–`5.0` | `1.0` | Standard dense cosine weight |
| `retrieval_config.fts_weight` | `0.0`–`5.0` | `0.7` | Strong lexical support for legal terminology & Tagalog keywords |
| `retrieval_config.rrf_k` | `1`–`200` | `60` | Standard RRF damping constant (matches CIVILEX `RRF k=60`) |
| `retrieval_config.min_similarity` | `0.0`–`1.0` | `0.20` | Filters pure noise while retaining multilingual Tagalog-to-English statutory matches (which typically score 0.25–0.45 in cosine space) |
| `retrieval_config.lexical_query_mode` | `websearch` \| `relaxed_or` \| `auto` | **`"auto"`** | Uses relaxed OR for natural-language statutory questions (great for English/Tagalog legal keywords) while preserving exact phrase matching |
| `retrieval_config.rerank_enabled` | `boolean` | `false` *(or `true` if Cohere/Jina rerank connection configured)* | Keep `false` on CPU-only host for low latency; set `true` + `"cohere"`/`"jina"` if cloud reranking is available |
| `retrieval_config.reranker` | `none` \| `cohere` \| `jina` \| `cross-encoder` | `"none"` *(or `"cohere"` / `"jina"`)* | Avoid local `"cross-encoder"` on CPU under concurrent load |
| `retrieval_config.nli_grounding_enabled` | `boolean` | **`true`** | Populates `grounding_score`, `grounding_status`, and `grounding_verdicts` mapped to CIVILEX's `legal_analytics` NLI card |
| `retrieval_config.default_metadata_filter` | DSL object \| `null` | `null` | Per-request filter is supplied dynamically by CIVILEX Gateway |
| `retrieval_config.neighbor_window` | `0` \| `1` \| `2` | `0` | Articles are self-contained atomic units; adjacent articles are handled better by `companion_graph` than sequential neighbor windows |
| `retrieval_config.mmr_enabled` | `boolean` | `true` | Reduces redundant near-duplicate chunks across federated statutes + cases |
| `retrieval_config.mmr_lambda` | `0.0`–`1.0` | `0.75` | Favors relevance (75%) with mild diversity (25%) |
| `retrieval_config.exclude_expired_documents` | `boolean` | `true` | Standard freshness safety |
| `retrieval_config.query_rewrite.enabled` | `boolean` | **`true`** *(with fast cloud/local LLM; set `false` if using 1-slot local 6GB GPU to avoid doubling GPU queue wait per turn!)* | Rewrites follow-up pronouns ("Paano kung hindi siya pumirma?") into standalone legal queries; **disable on 1-slot local GPU** to keep TTFT fast |
| `retrieval_config.query_rewrite.multi_query_count` | `1`–`3` | `1` *(single coreference condensation)* | Keeps retrieval fast; raise to `2` only with cloud rewrite LLM |
| `retrieval_config.query_rewrite.llm_connection_id` | UUID \| `null` | `<Cloud Fallback UUID>` or `null` | Pointing query rewrite to a fast cloud model avoids occupying the local GPU slot |
| `retrieval_config.semantic_cache.enabled` | `boolean` | `true` | Instant sub-second answers for repeated statutory lookups ("What is Article 1191?") |
| `retrieval_config.semantic_cache.similarity_threshold` | `0.90`–`0.999` | `0.97` | High threshold prevents false hits between different article numbers (e.g., Art. 1191 vs. Art. 1192) |
| `retrieval_config.semantic_cache.ttl_seconds` | `60`–`604800` | `86400` *(24h)* | Statutes rarely change; automatically invalidated on document/config edits |
| `retrieval_config.semantic_cache.cache_multi_turn` | `boolean` | `false` | Never cache context-dependent follow-up turns |
| `retrieval_config.exact_match.enabled` | `boolean` | **`true`** | Activates VectraForge's built-in RA 386, EO 209, Article, and G.R. No. extractor (`exact_lookup.py`) |
| `retrieval_config.exact_match.weight` | `0.0`–`5.0` | `3.0` | Guarantees queried Article numbers / G.R. numbers rank #1 above semantic distractors |
| `retrieval_config.exact_match.presets` | `["legal_citations", "codes_and_ids"]` | `["legal_citations"]` | Covers `Article X`, `Art. X`, `Artikulo X`, `Civil Code`, `Family Code`, `RA 386`, `EO 209`, `G.R. No.` |
| `retrieval_config.exact_match.metadata_keys` | string[] (max 16) | `["article_id", "article_number", "gr_number", "case_uid"]` | Exact metadata match keys indexed during migration |
| `retrieval_config.exact_match.custom_patterns` | rule[] (max 10) | `[]` | Built-in `legal_citations` preset already covers Philippine Civil/Family Code & Supreme Court dockets |
| `retrieval_config.exact_match.max_terms` | `1`–`30` | `12` | Supports multi-article ranges and comparisons |
| `retrieval_config.companion_graph.enabled` | `boolean` | **`true`** | Automatically pulls companion statutory provisions & linked jurisprudence |
| `retrieval_config.companion_graph.id_metadata_keys` | string[] (max 8) | `["article_id", "case_uid", "gr_number"]` | Identifiers used to match companion chunks |
| `retrieval_config.companion_graph.link_metadata_key` | string | `"related_ids"` | Reads per-chunk `metadata.related_ids` array (bypasses the 500-key `edges` cap!) |
| `retrieval_config.companion_graph.edges` | map (max 500 keys, 20 targets/key) | `{}` *(or top hub pairs from `STATUTORY_COMPANION_GRAPH`)* | Keep primary links in chunk `metadata.related_ids` |
| `retrieval_config.companion_graph.seed_top_n` | `1`–`8` | `4` | Expands companions from the top 4 retrieved chunks |
| `retrieval_config.companion_graph.max_companions` | `1`–`12` | `4` | Adds up to 4 high-value companion articles/cases without bloating context |
| `generation_config.temperature` | `0.0`–`2.0` | `0.2` | Low variance for statutory fidelity and consistent `[[META:...]]` formatting |
| `generation_config.max_tokens` | `1`–`200000` | `4096` | Supports thorough civil analyses & multi-case jurisprudence summaries without truncation |
| `generation_config.top_p` | `0.01`–`1.0` | `0.95` | Clean sampling |
| `generation_config.memory_enabled` | `boolean` | `true` | Enables multi-turn history windowing |
| `generation_config.memory_max_turns` | `0`–`20` | `10` | Retains 5 user + 5 assistant prior turns passed by CIVILEX Gateway |

#### E. Tab: `Indexing & Processing` (`chunking_strategy`, `chunking_config`, `processing_config`, `ingestion_config`)

*(Note: If you use the direct DB-to-DB migration script from Plan Phase 2, pre-embedded article chunks bypass ingestion. Configure these settings anyway so any future UI upload or re-index behaves identically.)*

| Field | Valid Values | Recommended Value | Why |
| :--- | :--- | :--- | :--- |
| `chunking_strategy` | `recursive` \| `heading` \| `sentence` \| `fixed_words` \| `hierarchical_context` \| `parent_child` \| `sentence_window` \| `semantic` \| `structure_aware` \| `proposition` | **`"heading"`** *(or `"hierarchical_context"`)* | Preserves statutory Book -> Title -> Chapter -> Article boundaries without splitting an Article mid-sentence |
| `chunk_size` | `100`–`4000` | `512` | Matches `intfloat/multilingual-e5-base` 512-token context limit |
| `chunk_overlap` | `0`–`chunk_size/2` | `64` | Safe overlap for multi-paragraph articles |
| `processing_config.text_normalization` | `boolean` | `true` | NFKC + ligature cleanup |
| `processing_config.dehyphenate_pdf` | `boolean` | `true` | Fixes line-wrapped statutory words |
| `processing_config.strip_headers_footers` | `boolean` | `true` | Removes repeated Official Gazette page headers/footers |
| `processing_config.header_footer_min_page_ratio` | `0.30`–`1.0` | `0.60` | Default threshold |
| `processing_config.strip_toc_lines` | `boolean` | `true` | Removes dotted table-of-contents lines |
| `processing_config.ingest_pii_redaction.enabled` | `boolean` | `false` | Public statutory text contains no citizen PII |
| `processing_config.extract_tables` | `boolean` | `true` | Preserves statutory schedules/tables |
| `processing_config.tabular_mode` | `markdown_table` \| `row_kv_records` | `"markdown_table"` | Clean rendering for legal schedules |
| `processing_config.ocr_mode` | `scanned_only` \| `embedded_images` \| `force_all` | `"scanned_only"` | Fast native text extraction |
| `processing_config.skip_blank_pages` | `boolean` | `true` | Skips empty PDF pages |
| `processing_config.enrich_metadata` | `boolean` | `true` | Extracts language, title, outline |
| `processing_config.min_chunk_tokens` | `0`–`200` | `10` | **Important:** Short Civil Code articles (e.g., 1-sentence provisions) can be 12–15 tokens; lowering from `15` to `10` prevents accidentally dropping short articles |
| `processing_config.min_alnum_ratio` | `0.0`–`0.95` | `0.25` | Standard signal gate |
| `processing_config.deduplicate_chunks` | `boolean` | `true` | Drops exact duplicates |
| `processing_config.near_deduplicate_chunks` | `boolean` | `false` | Keep `false` so similarly worded statutory articles are never dropped |
| `chunking_config.contextual_enrichment.enabled` | `boolean` | `false` | Statutory breadcrumb hierarchy is already embedded in chunk text/metadata |
| `ingestion_config.max_chunks_per_document` | `1`–ceiling | `10000` | Allows uploading the entire RA 386 document as one file if desired |
| `ingestion_config.max_ocr_pages` | `0`–ceiling | `50` | Standard limit |

---

### 5.2 KB #2: `philippine-jurisprudence` (Supreme Court Jurisprudence)

Only the differences from `civil-statutes` are highlighted below; all other settings remain identical.

| Setting | Recommended Value | Why |
| :--- | :--- | :--- |
| `name` | `philippine-jurisprudence` | Secondary KB in federated `kb_ids` |
| `embedding_model_id` / `embedding_dim` | `intfloat/multilingual-e5-base` / `768` | Matches lead KB for single-embed federated search |
| `chunking_strategy` | `"parent_child"` *(for new uploads)* | Embeds tight `200`-token child chunks for precise issue/doctrine matching while hydrating `1000`-token parent context (`parent_chunk_size: 1000`, `parent_chunk_overlap: 100`, `child_chunk_size: 200`, `child_chunk_overlap: 32`) |
| `retrieval_config.lexical_query_mode` | **`"websearch"`** | **CRITICAL PERFORMANCE SETTING:** With 350k+ jurisprudence chunks, `"relaxed_or"` causes broad OR GIN scans on generic words like "court" or "case". `"websearch"` keeps FTS queries strict and fast |
| `retrieval_config.exact_match.enabled` | `true` | Enables instant exact lookup on `G.R. No. XXXXX` and `A.M. No.` |
| `retrieval_config.exact_match.weight` | `3.5` | Ensures explicit case docket queries surface the exact Supreme Court decision |
| `retrieval_config.exact_match.metadata_keys` | `["gr_number", "case_uid", "article_id"]` | Matches migrated case metadata |
| `retrieval_config.companion_graph.enabled` | `true` | Links cases back to governing `article_id` via `metadata.related_ids` |
| `retrieval_config.companion_graph.id_metadata_keys` | `["case_uid", "gr_number", "article_id"]` | Cross-references statutes and cases |
| `retrieval_config.top_k` | `8` | Balanced case recall |
| `retrieval_config.min_similarity` | `0.25` | Slightly tighter threshold to avoid noisy jurisprudence |
| `processing_config.strip_headers_footers` | `true` | Removes repeated Supreme Court reporter headers |
| `processing_config.min_chunk_tokens` | `20` | Filters tiny procedural lines |

---

### 5.3 KB #3: `user-documents` (Private Citizen-Uploaded Legal Documents)

Every citizen file uploaded through CIVILEX (`/api/documents/upload`) lands here with `metadata: { visibility: "private", external_user_id: "<user_uuid>", civilex_document_id: "<doc_uuid>" }`.

| Setting | Recommended Value | Why |
| :--- | :--- | :--- |
| `name` | `user-documents` | Included in `kb_ids` ONLY when a user has an active `document_id` |
| `embedding_model_id` / `embedding_dim` | `intfloat/multilingual-e5-base` / `768` | Matches shared KBs for single-embed federated search |
| `chunking_strategy` | **`"structure_aware"`** | Preserves contract clauses, numbered lists, and Markdown tables with repeated headers |
| `chunk_size` / `chunk_overlap` | `512` / `64` | Ideal clause-level granularity for 512-token E5 model |
| `processing_config.text_normalization` | `true` | Normalizes smart quotes, ligatures, and weird Word/PDF encodings |
| `processing_config.dehyphenate_pdf` | `true` | Repairs scanned/PDF line-break hyphenations |
| `processing_config.strip_headers_footers` | `true` | Strips repeated law-firm letterhead / page numbers across multi-page contracts |
| `processing_config.strip_toc_lines` | `false` | Keep `false` on short citizen agreements to avoid removing signature/witness lines with dots or underscores |
| `processing_config.extract_tables` | `true` | Extracts payment schedules, loan amortization tables, and signature blocks |
| `processing_config.tabular_mode` | `"markdown_table"` | Clean LLM-readable tables |
| `processing_config.ocr_mode` | **`"scanned_only"`** *(upgrade to `"embedded_images"` if citizens often paste photographed clauses inside Word/PDF)* | Runs PaddleOCR ONNX automatically on scanned PDFs and `.png`/`.jpg`/`.jpeg` uploads |
| `processing_config.skip_blank_pages` | `true` | Avoids wasting OCR budget on blank backs of scanned deeds |
| `processing_config.ingest_pii_redaction.enabled` | **`false`** | **Important:** Citizens often ask about party names, addresses, or amounts in their own contracts; keep ingestion PII scrubbing off so document review remains accurate |
| `processing_config.min_chunk_tokens` | `10` | Retains short clauses (e.g., notary jurat or penalty clauses) |
| `processing_config.min_alnum_ratio` | `0.20` | Tolerates signature/blank-line legal templates |
| `processing_config.deduplicate_chunks` | `true` | Removes accidental duplicate clauses |
| `processing_config.near_deduplicate_chunks` | `false` | Never drop similar-looking numbered obligations |
| `retrieval_config.neighbor_window` | **`1`** | Expands ±1 adjacent chunk on retrieved contract clauses so multi-paragraph clauses and exceptions are never cut off |
| `retrieval_config.lexical_query_mode` | `"auto"` | Matches exact clause numbers ("Section 4", "Paragraph 2") and Tagalog questions |
| `retrieval_config.exact_match.enabled` | `true` | Matches `Section X`, `Article X`, and contract codes |
| `retrieval_config.exact_match.presets` | `["legal_citations", "codes_and_ids"]` | Catches section/clause identifiers and reference numbers |
| `retrieval_config.semantic_cache.enabled` | **`false`** | **CRITICAL:** Private user documents change on canvas edits and are user-scoped; disable semantic caching on `user-documents` |
| `retrieval_config.exclude_expired_documents` | `true` | Supports optional TTL cleanup of temporary user uploads |
| `ingestion_config.max_chunks_per_document` | `1500` | Guards against accidental giant uploads |
| `ingestion_config.max_ocr_pages` | `30` | Keeps user upload OCR latency predictable |

---

### 5.4 Ready-to-Use JSON Payloads (`POST /api/knowledge-bases` or `PATCH /api/knowledge-bases/:kbId`)

You can apply the `civil-statutes` lead KB configuration directly via API instead of clicking through every tab:

```json
{
  "name": "civil-statutes",
  "description": "Civil Code of the Philippines (RA 386) and Family Code (EO 209)",
  "embedding_model_id": "intfloat/multilingual-e5-base",
  "embedding_dim": 768,
  "default_llm_connection_id": "<PRIMARY_LMSTUDIO_CONN_UUID>",
  "fallback_llm_connection_id": "<FALLBACK_CLOUD_CONN_UUID>",
  "chunk_size": 512,
  "chunk_overlap": 64,
  "chunking_strategy": "heading",
  "system_prompt": "<PASTE_ALL_IN_ONE_MASTER_SYSTEM_PROMPT_FROM_PLAN_SECTION_6>",
  "processing_config": {
    "text_normalization": true,
    "dehyphenate_pdf": true,
    "strip_headers_footers": true,
    "header_footer_min_page_ratio": 0.6,
    "strip_toc_lines": true,
    "ingest_pii_redaction": {
      "enabled": false,
      "entities": ["email", "phone", "credit_card", "ssn_id"],
      "custom_patterns": []
    },
    "extract_tables": true,
    "tabular_mode": "markdown_table",
    "ocr_mode": "scanned_only",
    "skip_blank_pages": true,
    "enrich_metadata": true,
    "min_chunk_tokens": 10,
    "min_alnum_ratio": 0.25,
    "deduplicate_chunks": true,
    "near_deduplicate_chunks": false,
    "simhash_max_hamming_distance": 3
  },
  "retrieval_config": {
    "top_k": 10,
    "vector_weight": 1.0,
    "fts_weight": 0.7,
    "rrf_k": 60,
    "min_similarity": 0.20,
    "reranker": "none",
    "rerank_enabled": false,
    "nli_grounding_enabled": true,
    "default_metadata_filter": null,
    "neighbor_window": 0,
    "mmr_enabled": true,
    "mmr_lambda": 0.75,
    "exclude_expired_documents": true,
    "lexical_query_mode": "auto",
    "query_rewrite": {
      "enabled": false,
      "multi_query_count": 1,
      "llm_connection_id": null
    },
    "semantic_cache": {
      "enabled": true,
      "similarity_threshold": 0.97,
      "ttl_seconds": 86400,
      "cache_multi_turn": false
    },
    "exact_match": {
      "enabled": true,
      "weight": 3.0,
      "presets": ["legal_citations"],
      "metadata_keys": ["article_id", "article_number", "gr_number", "case_uid"],
      "custom_patterns": [],
      "max_terms": 12
    },
    "companion_graph": {
      "enabled": true,
      "id_metadata_keys": ["article_id", "case_uid", "gr_number"],
      "link_metadata_key": "related_ids",
      "edges": {},
      "seed_top_n": 4,
      "max_companions": 4
    }
  },
  "prompt_config": {
    "assistant_name": "CIVIL-LEX",
    "company_name": "CIVIL-LEX Philippine Civil Law Assistant",
    "tone": "friendly",
    "output_format": "markdown",
    "response_language": "match_user",
    "citation_style": "source_list_only",
    "disclaimer_text": "",
    "starter_prompts": [
      "Ano ang Article 1191 ng Civil Code?",
      "What are the grounds for psychological incapacity under Article 36 of the Family Code?",
      "Hindi nagbayad ng utang ang kaibigan ko, pwede ba siyang makulong?"
    ]
  },
  "generation_config": {
    "temperature": 0.2,
    "max_tokens": 4096,
    "top_p": 0.95,
    "memory_enabled": true,
    "memory_max_turns": 10
  },
  "guardrail_config": {
    "strict_context_only": false,
    "abstention_min_similarity": 0.0,
    "fallback_message": "I could not find the requested Philippine Civil Code or Family Code provision in the retrieved database.",
    "blocked_topics": [],
    "blocked_keywords": [],
    "blocked_topic_response": "I can only assist with lawful matters under the Philippine Civil Code (RA 386) and Family Code (EO 209).",
    "prompt_injection_defense": true,
    "pii_redaction": {
      "enabled": false,
      "redact_input": true,
      "redact_output": false,
      "entities": ["email", "phone", "credit_card", "ssn_id"]
    },
    "nli_min_score_threshold": 0.75,
    "nli_on_fail_action": "warn",
    "max_query_chars": 4000
  },
  "ingestion_config": {
    "max_chunks_per_document": 10000,
    "max_ocr_pages": 50
  }
}
```

---

## 6. Step 5 — Scoped Developer API Key (`/api-keys`) & CIVILEX Gateway Wiring

Navigate to **API Keys (`/api-keys`)** in the `CIVILEX Production` workspace and create one dedicated server-to-server key for `civilex-thesis/backend-node`:

| Field | Recommended Value | Rationale |
| :--- | :--- | :--- |
| `name` | `civilex-backend-gateway-prod` | Clear audit log attribution |
| `allowed_kb_ids` | `["<STATUTES_KB_ID>", "<CASES_KB_ID>", "<USER_DOCS_KB_ID>"]` | Strict least-privilege KB isolation (cannot touch other KBs or create new KBs) |
| `scopes` | `["chat", "retrieve", "documents:read", "documents:write", "kbs:read", "ops:read"]` | Minimum required scopes out of VectraForge's 9 valid scopes (`retrieve`, `chat`, `documents:read`, `documents:write`, `kbs:read`, `kbs:write`, `analytics:read`, `ops:read`, `ops:write`) |
| `rate_limit_rpm` | `300` *(or higher under stress testing; valid range `1`–`10000`)* | Gateway aggregates all CIVILEX citizens behind one key; default `60` RPM is too low for multi-user bursts |
| `expires_in_days` | `365` | Rotate cleanly via `POST /api/api-keys/:id/rotate` before expiry |

Copy the one-time `rag_sk_live_...` secret into `/home/rence/github_repos/civilex-thesis/backend-node/.env`:

```env
VECTRAFORGE_API_URL=http://127.0.0.1:4010
VECTRAFORGE_API_KEY=rag_sk_live_<copied_once_secret>
VF_KB_STATUTES_ID=<civil-statutes-uuid>
VF_KB_CASES_ID=<philippine-jurisprudence-uuid>
VF_KB_USER_DOCS_ID=<user-documents-uuid>
VF_DEFAULT_LLM_CONNECTION_ID=<optional-primary-llm-uuid>
```

---

## 7. Step 6 — Blueprints, Versioning, Eval Studio, Alerts & Observability

### 7.1 Save a Pipeline Blueprint & Lock Config Versions (`/templates`)

1. After verifying `civil-statutes`, open **Templates / Blueprints (`/templates`)** and save its configuration as **`CIVILEX Legal RAG v1`**.
2. Every subsequent edit to `civil-statutes` automatically records a `kb_config_versions` snapshot—use the version diff & one-click rollback before deploying prompt or retrieval weight changes.

### 7.2 Set Up Eval Studio Benchmark (`/evaluations` & KB `Eval Studio` Tab)

1. Import a 30–50 case CSV/JSONL golden dataset into `civil-statutes` covering:
   - Exact single-article lookups (English & Tagalog)
   - Multi-article comparisons
   - Jurisprudence G.R. No. & doctrine queries
   - False-premise distractor queries
   - Out-of-domain specialized law redirections (Labor, Criminal, Tax)
   - Non-legal & illicit contract refusals
2. Run both **Retrieval-Only** (`RecallAtK`, `MRR`, `NDCG`, `CitationHit`) and **Full RAG** (`Faithfulness`, `AnswerRelevancy`, `AnswerCorrectness` via your Cloud LLM as Judge) benchmarks.
3. Use **Ephemeral Config Overrides** in Eval Studio to A/B test `exact_match.weight`, `mmr_lambda`, or prompt edits without mutating the live production KB.

### 7.3 Webhooks, Alerts, Jobs & Traces (`/alerts`, `/jobs`, `/traces`)

1. **Alerts (`/alerts`):** Create alert rules targeting Slack/Discord/Webhook/Email for:
   - Document ingestion failure spikes in `user-documents`
   - Eval Studio faithfulness regression below `0.85`
2. **Jobs & Cache (`/jobs`):** Use this console to monitor live citizen document OCR/embedding jobs, cancel stuck jobs, or flush the `civil-statutes` Semantic Cache after updating the All-in-One System Prompt.
3. **Query Traces (`/traces`):** Inspect per-stage p50/p95 latency waterfalls (`query_embed`, `hybrid_search`, `context_expand`, `llm_stream`, `nli_grounding`), verify `[[META:...]]` classification accuracy in Playground replay, and promote failing edge cases directly into your Eval Studio dataset.

---

## 8. Step 7 — End-to-End Verification Commands (`curl`)

Run these checks after completing Steps 1–6 (replace placeholders with your real key and KB UUIDs):

```bash
export VF_URL="http://127.0.0.1:4010"
export VF_KEY="rag_sk_live_YOUR_KEY"
export KB_STATUTES="YOUR_STATUTES_KB_UUID"
export KB_CASES="YOUR_CASES_KB_UUID"
export KB_DOCS="YOUR_USER_DOCS_KB_UUID"

# 1. Verify VectraForge Gateway & API Key scope (expect 200 with 3 KBs)
curl -sS -H "Authorization: Bearer $VF_KEY" "$VF_URL/v1/kbs" | jq '.knowledge_bases | map({id, name, embedding_model_id, embedding_dim})'

# 2. Verify Exact Match + Companion Graph retrieval on Article 1191
curl -sS -X POST "$VF_URL/v1/retrieve" \
  -H "Authorization: Bearer $VF_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"kb_ids\": [\"$KB_STATUTES\", \"$KB_CASES\"],
    \"query\": \"Ano ang Article 1191 ng Civil Code?\",
    \"top_k\": 6
  }" | jq '{latency_ms, count: (.chunks | length), top_ids: [.chunks[] | {kb: .metadata.kb_name, art: .metadata.article_id, gr: .metadata.gr_number, exact: .exact_match_score, sim: .vector_similarity}]}'

# 3. Verify All-in-One System Prompt classification on Out-of-Domain (Labor Law -> DOLE/NLRC)
curl -sS -X POST "$VF_URL/v1/chat" \
  -H "Authorization: Bearer $VF_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"kb_ids\": [\"$KB_STATUTES\", \"$KB_CASES\"],
    \"query\": \"My employer terminated me without notice or hearing. How do I file illegal dismissal?\",
    \"stream\": false
  }" | jq '{answer, grounding: .rag_analytics.grounding_status, model: .rag_analytics.model_id}'

# 4. Verify Federated User-Document Isolation Filter (User A's doc + public law only via kb_filters)
curl -sS -X POST "$VF_URL/v1/retrieve" \
  -H "Authorization: Bearer $VF_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"kb_ids\": [\"$KB_STATUTES\", \"$KB_CASES\", \"$KB_DOCS\"],
    \"query\": \"Review the lease termination clause in my uploaded contract\",
    \"kb_filters\": {
      \"$KB_DOCS\": {
        \"\$and\": [
          { \"external_user_id\": { \"\$eq\": \"USER_A_UUID\" } },
          { \"civilex_document_id\": { \"\$eq\": \"DOC_A_UUID\" } }
        ]
      }
    },
    \"top_k\": 8
  }" | jq '[.chunks[] | {kb: .metadata.kb_name, vis: .metadata.visibility, owner: .metadata.external_user_id}]'
```

### Pass Criteria

- Check 1 returns `200` with exactly your 3 KBs, all `768`-d `intfloat/multilingual-e5-base`.
- Check 2 returns `RA386-ART1191` at rank #1 with `exact_match_score > 0` plus companion articles/linked cases.
- Check 3 starts with `[[META:domain=other_legal;target=Labor Law;mode=refusal]]` and politely redirects the citizen to DOLE / NLRC / SEnA without citing Labor Code article numbers or short-circuiting with a generic abstention message.
- Check 4 returns ONLY `visibility: "public"` chunks and `USER_A_UUID`'s `DOC_A_UUID` chunks—never any other user's private document.
