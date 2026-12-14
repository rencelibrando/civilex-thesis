#!/usr/bin/env python3
"""Bootstrap CIVILEX workspace in VectraForge and migrate statutory/jurisprudence corpus."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import secrets
import sys
import uuid
from collections import defaultdict
from pathlib import Path

import psycopg2
from psycopg2.extras import Json, RealDictCursor, execute_values

ROOT_DIR = Path(__file__).resolve().parent.parent
PLAN_PATH = ROOT_DIR / "docs" / "VECTRAFORGE_OPTION_A_PLAN.md"

EMBEDDING_MODEL_ID = "intfloat/multilingual-e5-base"
EMBEDDING_DIM = 768
API_KEY_PREFIX = "rag_sk_live_"
CASE_KB_DOC_NAMESPACE = uuid.UUID("7f3b5f8e-3c1f-4d8e-9a4a-8d7f6c5b4a3e")
STATUTE_DOC_NAMESPACE = uuid.UUID("4a9d8c7b-6e5f-4c3b-2a1f-0e9d8c7b6a5f")

STATUTORY_COMPANION_GRAPH: dict[str, list[str]] = {
    "RA386-ART1191": ["RA386-ART1170", "RA386-ART1169", "RA386-ART1385"],
    "RA386-ART1170": ["RA386-ART1169", "RA386-ART1191", "RA386-ART2201", "RA386-ART2209"],
    "RA386-ART1169": ["RA386-ART1170", "RA386-ART1191", "RA386-ART1231", "RA386-ART1956", "RA386-ART2209"],
    "RA386-ART1231": ["RA386-ART1232", "RA386-ART1169", "RA386-ART1170", "RA386-ART1249"],
    "RA386-ART1305": ["RA386-ART1318", "RA386-ART1159"],
    "RA386-ART1318": ["RA386-ART1319", "RA386-ART1347", "RA386-ART1350"],
    "RA386-ART1381": ["RA386-ART1385", "RA386-ART1191"],
    "RA386-ART1390": ["RA386-ART1391", "RA386-ART1398"],
    "RA386-ART1409": ["RA386-ART1410", "RA386-ART1411", "RA386-ART1491"],
    "RA386-ART1491": ["RA386-ART1409"],
    "RA386-ART1956": ["RA386-ART1953", "RA386-ART1249", "RA386-ART2209", "RA386-ART1169"],
    "RA386-ART1953": ["RA386-ART1956", "RA386-ART1933", "RA386-ART1249"],
    "RA386-ART1933": ["RA386-ART1953", "RA386-ART1956"],
    "RA386-ART1249": ["RA386-ART1956", "RA386-ART1231", "RA386-ART1169"],
    "RA386-ART2209": ["RA386-ART1956", "RA386-ART1169", "RA386-ART1170"],
    "RA386-ART1413": ["RA386-ART1956", "RA386-ART2209"],
    "RA386-ART1458": ["RA386-ART1475", "RA386-ART1498"],
    "RA386-ART1561": ["RA386-ART1566", "RA386-ART1567", "RA386-ART1571"],
    "RA386-ART1566": ["RA386-ART1561", "RA386-ART1567"],
    "RA386-ART1567": ["RA386-ART1561", "RA386-ART1566", "RA386-ART1571"],
    "RA386-ART2176": ["RA386-ART2180", "RA386-ART2199", "RA386-ART2206", "RA386-ART2219"],
    "RA386-ART2180": ["RA386-ART2176", "RA386-ART2199", "RA386-ART2206"],
    "RA386-ART2199": ["RA386-ART2200", "RA386-ART2219", "RA386-ART2229"],
    "RA386-ART2206": ["RA386-ART2176", "RA386-ART2199"],
    "RA386-ART19": ["RA386-ART20", "RA386-ART21"],
    "RA386-ART20": ["RA386-ART19", "RA386-ART21"],
    "RA386-ART21": ["RA386-ART19", "RA386-ART20", "RA386-ART2219"],
    "RA386-ART32": ["RA386-ART2219"],
    "RA386-ART33": ["RA386-ART2176", "RA386-ART2177"],
    "RA386-ART448": ["RA386-ART546", "RA386-ART548"],
    "RA386-ART484": ["RA386-ART494", "RA386-ART500"],
    "RA386-ART494": ["RA386-ART484", "RA386-ART495"],
    "RA386-ART649": ["RA386-ART650"],
    "RA386-ART777": ["RA386-ART886", "RA386-ART887"],
    "RA386-ART887": ["RA386-ART888", "RA386-ART892", "RA386-ART960"],
    "EO209-ART36": ["EO209-ART68", "EO209-ART69"],
    "RA386-ART36": ["RA386-ART68", "RA386-ART69"],
    "RA386-ART1643": ["RA386-ART1654", "RA386-ART1657", "RA386-ART1673"],
    "RA386-ART1654": ["RA386-ART1657", "RA386-ART1658", "RA386-ART1659", "RA386-ART1662", "RA386-ART1663"],
    "RA386-ART1657": ["RA386-ART1654", "RA386-ART1659", "RA386-ART1673"],
    "RA386-ART1658": ["RA386-ART1654", "RA386-ART1659", "RA386-ART1662", "RA386-ART1663"],
    "RA386-ART1659": ["RA386-ART1654", "RA386-ART1657", "RA386-ART1658", "RA386-ART1663"],
    "RA386-ART1662": ["RA386-ART1654", "RA386-ART1658", "RA386-ART1663", "RA386-ART1659"],
    "RA386-ART1663": ["RA386-ART1654", "RA386-ART1658", "RA386-ART1662", "RA386-ART1678"],
    "RA386-ART1673": ["RA386-ART1654", "RA386-ART1657", "RA386-ART1670"],
    "RA386-ART1678": ["RA386-ART1654", "RA386-ART1663", "RA386-ART1657"],
}


def load_master_system_prompt() -> str:
    """Extract the unified system prompt from VECTRAFORGE_OPTION_A_PLAN.md."""
    content = PLAN_PATH.read_text(encoding="utf-8")
    marker = "## 6. Draft: All-in-One Unified Master System Prompt"
    idx = content.find(marker)
    if idx == -1:
        raise RuntimeError(f"Could not find Section 6 in {PLAN_PATH}")
    tail = content[idx:]
    match = re.search(r"```markdown\n(.*?)\n```\s*\n---", tail, re.DOTALL)
    if not match:
        raise RuntimeError(f"Could not extract markdown prompt block from {PLAN_PATH}")
    return match.group(1).strip()


def resolve_workspace(vf_cur, workspace_id: str | None) -> dict:
    if workspace_id:
        vf_cur.execute(
            "SELECT id, name, owner_id FROM public.workspaces WHERE id = %s::uuid",
            (workspace_id,),
        )
        row = vf_cur.fetchone()
        if not row:
            raise RuntimeError(f"Workspace {workspace_id} not found in VectraForge.")
        return dict(row)

    vf_cur.execute(
        """
        SELECT id, name, owner_id
        FROM public.workspaces
        WHERE name ILIKE '%civilex%'
        ORDER BY created_at ASC
        LIMIT 1
        """
    )
    row = vf_cur.fetchone()
    if row:
        return dict(row)

    vf_cur.execute("SELECT id, email FROM auth.users ORDER BY created_at ASC LIMIT 1")
    user_row = vf_cur.fetchone()
    if not user_row:
        raise RuntimeError("No auth.users found in VectraForge; create a user first or pass --workspace-id.")

    new_ws_id = str(uuid.uuid4())
    slug = f"civilex-prod-{new_ws_id[:8]}"
    vf_cur.execute(
        """
        INSERT INTO public.workspaces (id, name, slug, owner_id, plan_tier, settings)
        VALUES (%s::uuid, %s, %s, %s::uuid, 'enterprise', %s::jsonb)
        RETURNING id, name, owner_id
        """,
        (
            new_ws_id,
            "Civilex's Workspace",
            slug,
            user_row["id"],
            json.dumps({"company_name": "CIVIL-LEX Philippine Civil Law Assistant"}),
        ),
    )
    ws = dict(vf_cur.fetchone())
    vf_cur.execute(
        """
        INSERT INTO public.workspace_members (workspace_id, user_id, role)
        VALUES (%s::uuid, %s::uuid, 'owner')
        ON CONFLICT (workspace_id, user_id) DO NOTHING
        """,
        (ws["id"], user_row["id"]),
    )
    return ws


def ensure_llm_connection(vf_cur, workspace_id: str, lm_studio_url: str, lm_studio_model: str) -> str:
    vf_cur.execute(
        """
        SELECT id, is_default
        FROM public.llm_connections
        WHERE workspace_id = %s::uuid AND purpose = 'chat'
        ORDER BY is_default DESC, created_at ASC
        """,
        (workspace_id,),
    )
    existing = vf_cur.fetchall()
    if existing:
        return str(existing[0]["id"])

    conn_id = str(uuid.uuid4())
    vf_cur.execute(
        """
        INSERT INTO public.llm_connections (
            id, workspace_id, name, purpose, provider, base_url, model_id,
            default_params, context_window_tokens, is_default, last_test_status
        )
        VALUES (
            %s::uuid, %s::uuid, %s, 'chat', 'lmstudio', %s, %s,
            %s::jsonb, 65536, TRUE, 'untested'
        )
        RETURNING id
        """,
        (
            conn_id,
            workspace_id,
            "CIVILEX Gemma 4 E4B (ZeroTier LM Studio)",
            lm_studio_url,
            lm_studio_model,
            json.dumps({"temperature": 0.2, "max_tokens": 4096, "top_p": 0.95}),
        ),
    )
    return str(vf_cur.fetchone()["id"])


def upsert_knowledge_base(
    vf_cur,
    *,
    workspace_id: str,
    name: str,
    description: str,
    default_llm_connection_id: str | None,
    chunking_strategy: str,
    system_prompt: str,
    retrieval_config: dict,
    prompt_config: dict,
    generation_config: dict,
    guardrail_config: dict,
    processing_config: dict,
    ingestion_config: dict,
    chunking_config: dict | None = None,
) -> str:
    vf_cur.execute(
        """
        SELECT id FROM public.knowledge_bases
        WHERE workspace_id = %s::uuid AND name = %s
        LIMIT 1
        """,
        (workspace_id, name),
    )
    row = vf_cur.fetchone()
    if row:
        kb_id = str(row["id"])
        vf_cur.execute(
            """
            UPDATE public.knowledge_bases
               SET description = %s,
                   default_llm_connection_id = COALESCE(default_llm_connection_id, %s::uuid),
                   chunking_strategy = %s,
                   system_prompt = %s,
                   retrieval_config = %s::jsonb,
                   prompt_config = %s::jsonb,
                   generation_config = %s::jsonb,
                   guardrail_config = %s::jsonb,
                   processing_config = %s::jsonb,
                   ingestion_config = %s::jsonb,
                   chunking_config = %s::jsonb
             WHERE id = %s::uuid
            """,
            (
                description,
                default_llm_connection_id,
                chunking_strategy,
                system_prompt,
                json.dumps(retrieval_config),
                json.dumps(prompt_config),
                json.dumps(generation_config),
                json.dumps(guardrail_config),
                json.dumps(processing_config),
                json.dumps(ingestion_config),
                json.dumps(chunking_config or {}),
                kb_id,
            ),
        )
        return kb_id

    kb_id = str(uuid.uuid4())
    vf_cur.execute(
        """
        INSERT INTO public.knowledge_bases (
            id, workspace_id, name, description,
            embedding_model_id, embedding_dim, default_llm_connection_id,
            chunk_size, chunk_overlap, chunking_strategy, system_prompt,
            retrieval_config, prompt_config, generation_config, guardrail_config,
            processing_config, ingestion_config, chunking_config
        )
        VALUES (
            %s::uuid, %s::uuid, %s, %s,
            %s, %s, %s::uuid,
            512, 64, %s, %s,
            %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb,
            %s::jsonb, %s::jsonb, %s::jsonb
        )
        RETURNING id
        """,
        (
            kb_id,
            workspace_id,
            name,
            description,
            EMBEDDING_MODEL_ID,
            EMBEDDING_DIM,
            default_llm_connection_id,
            chunking_strategy,
            system_prompt,
            json.dumps(retrieval_config),
            json.dumps(prompt_config),
            json.dumps(generation_config),
            json.dumps(guardrail_config),
            json.dumps(processing_config),
            json.dumps(ingestion_config),
            json.dumps(chunking_config or {}),
        ),
    )
    return str(vf_cur.fetchone()["id"])


def bootstrap_kbs(vf_cur, workspace_id: str, default_llm_id: str | None) -> dict[str, str]:
    master_prompt = load_master_system_prompt()
    common_prompt_cfg = {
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
            "Hindi nagbayad ng utang ang kaibigan ko, pwede ba siyang makulong?",
        ],
    }
    common_gen_cfg = {
        "temperature": 0.2,
        "max_tokens": 4096,
        "top_p": 0.95,
        "memory_enabled": True,
        "memory_max_turns": 10,
    }
    common_guardrail_cfg = {
        "strict_context_only": False,
        "abstention_min_similarity": 0.0,
        "fallback_message": "I could not find the requested Philippine Civil Code or Family Code provision in the retrieved database.",
        "blocked_topics": [],
        "blocked_keywords": [],
        "blocked_topic_response": "I can only assist with lawful matters under the Philippine Civil Code (RA 386) and Family Code (EO 209).",
        "prompt_injection_defense": True,
        "pii_redaction": {
            "enabled": False,
            "redact_input": True,
            "redact_output": False,
            "entities": ["email", "phone", "credit_card", "ssn_id"],
        },
        "nli_min_score_threshold": 0.75,
        "nli_on_fail_action": "warn",
        "max_query_chars": 4000,
    }

    statutes_id = upsert_knowledge_base(
        vf_cur,
        workspace_id=workspace_id,
        name="civil-statutes",
        description="Civil Code of the Philippines (RA 386) and Family Code (EO 209)",
        default_llm_connection_id=default_llm_id,
        chunking_strategy="heading",
        system_prompt=master_prompt,
        retrieval_config={
            "top_k": 10,
            "vector_weight": 1.0,
            "fts_weight": 0.7,
            "rrf_k": 60,
            "min_similarity": 0.20,
            "reranker": "none",
            "rerank_enabled": False,
            "nli_grounding_enabled": True,
            "default_metadata_filter": None,
            "neighbor_window": 0,
            "mmr_enabled": True,
            "mmr_lambda": 0.75,
            "exclude_expired_documents": True,
            "lexical_query_mode": "auto",
            "query_rewrite": {"enabled": False, "multi_query_count": 1, "llm_connection_id": None},
            "semantic_cache": {"enabled": True, "similarity_threshold": 0.97, "ttl_seconds": 86400, "cache_multi_turn": False},
            "exact_match": {
                "enabled": True,
                "weight": 3.0,
                "presets": ["legal_citations"],
                "metadata_keys": ["article_id", "article_number", "gr_number", "case_uid"],
                "custom_patterns": [],
                "max_terms": 12,
            },
            "companion_graph": {
                "enabled": True,
                "id_metadata_keys": ["article_id", "case_uid", "gr_number"],
                "link_metadata_key": "related_ids",
                "edges": {},
                "seed_top_n": 4,
                "max_companions": 4,
            },
        },
        prompt_config=common_prompt_cfg,
        generation_config=common_gen_cfg,
        guardrail_config=common_guardrail_cfg,
        processing_config={
            "text_normalization": True,
            "dehyphenate_pdf": True,
            "strip_headers_footers": True,
            "header_footer_min_page_ratio": 0.6,
            "strip_toc_lines": True,
            "ingest_pii_redaction": {"enabled": False, "entities": ["email", "phone", "credit_card", "ssn_id"], "custom_patterns": []},
            "extract_tables": True,
            "tabular_mode": "markdown_table",
            "ocr_mode": "scanned_only",
            "skip_blank_pages": True,
            "enrich_metadata": True,
            "min_chunk_tokens": 10,
            "min_alnum_ratio": 0.25,
            "deduplicate_chunks": True,
            "near_deduplicate_chunks": False,
            "simhash_max_hamming_distance": 3,
        },
        ingestion_config={"max_chunks_per_document": 10000, "max_ocr_pages": 50},
    )

    cases_id = upsert_knowledge_base(
        vf_cur,
        workspace_id=workspace_id,
        name="philippine-jurisprudence",
        description="Philippine Supreme Court civil jurisprudence decisions",
        default_llm_connection_id=default_llm_id,
        chunking_strategy="parent_child",
        system_prompt=master_prompt,
        retrieval_config={
            "top_k": 8,
            "vector_weight": 1.0,
            "fts_weight": 0.7,
            "rrf_k": 60,
            "min_similarity": 0.25,
            "reranker": "none",
            "rerank_enabled": False,
            "nli_grounding_enabled": True,
            "default_metadata_filter": None,
            "neighbor_window": 0,
            "mmr_enabled": True,
            "mmr_lambda": 0.75,
            "exclude_expired_documents": True,
            "lexical_query_mode": "websearch",
            "query_rewrite": {"enabled": False, "multi_query_count": 1, "llm_connection_id": None},
            "semantic_cache": {"enabled": True, "similarity_threshold": 0.97, "ttl_seconds": 86400, "cache_multi_turn": False},
            "exact_match": {
                "enabled": True,
                "weight": 3.5,
                "presets": ["legal_citations"],
                "metadata_keys": ["gr_number", "case_uid", "article_id"],
                "custom_patterns": [],
                "max_terms": 12,
            },
            "companion_graph": {
                "enabled": True,
                "id_metadata_keys": ["case_uid", "gr_number", "article_id"],
                "link_metadata_key": "related_ids",
                "edges": {},
                "seed_top_n": 4,
                "max_companions": 4,
            },
        },
        prompt_config=common_prompt_cfg,
        generation_config=common_gen_cfg,
        guardrail_config=common_guardrail_cfg,
        processing_config={
            "text_normalization": True,
            "dehyphenate_pdf": True,
            "strip_headers_footers": True,
            "header_footer_min_page_ratio": 0.6,
            "strip_toc_lines": False,
            "ingest_pii_redaction": {"enabled": False, "entities": ["email", "phone", "credit_card", "ssn_id"], "custom_patterns": []},
            "extract_tables": True,
            "tabular_mode": "markdown_table",
            "ocr_mode": "scanned_only",
            "skip_blank_pages": True,
            "enrich_metadata": True,
            "min_chunk_tokens": 20,
            "min_alnum_ratio": 0.25,
            "deduplicate_chunks": True,
            "near_deduplicate_chunks": False,
            "simhash_max_hamming_distance": 3,
        },
        ingestion_config={"max_chunks_per_document": 2000, "max_ocr_pages": 50},
        chunking_config={"parent_chunk_size": 1000, "parent_chunk_overlap": 100, "child_chunk_size": 200, "child_chunk_overlap": 32},
    )

    user_docs_id = upsert_knowledge_base(
        vf_cur,
        workspace_id=workspace_id,
        name="user-documents",
        description="Private citizen-uploaded legal documents isolated by metadata filters",
        default_llm_connection_id=default_llm_id,
        chunking_strategy="structure_aware",
        system_prompt=master_prompt,
        retrieval_config={
            "top_k": 8,
            "vector_weight": 1.0,
            "fts_weight": 0.7,
            "rrf_k": 60,
            "min_similarity": 0.20,
            "reranker": "none",
            "rerank_enabled": False,
            "nli_grounding_enabled": True,
            "default_metadata_filter": None,
            "neighbor_window": 1,
            "mmr_enabled": False,
            "mmr_lambda": 0.7,
            "exclude_expired_documents": True,
            "lexical_query_mode": "auto",
            "query_rewrite": {"enabled": False, "multi_query_count": 1, "llm_connection_id": None},
            "semantic_cache": {"enabled": False, "similarity_threshold": 0.96, "ttl_seconds": 3600, "cache_multi_turn": False},
            "exact_match": {
                "enabled": True,
                "weight": 2.5,
                "presets": ["legal_citations", "codes_and_ids"],
                "metadata_keys": ["identifier", "article_id", "article_number", "code"],
                "custom_patterns": [],
                "max_terms": 12,
            },
            "companion_graph": {
                "enabled": False,
                "id_metadata_keys": ["identifier", "article_id", "code"],
                "link_metadata_key": "related_ids",
                "edges": {},
                "seed_top_n": 4,
                "max_companions": 4,
            },
        },
        prompt_config=common_prompt_cfg,
        generation_config=common_gen_cfg,
        guardrail_config=common_guardrail_cfg,
        processing_config={
            "text_normalization": True,
            "dehyphenate_pdf": True,
            "strip_headers_footers": True,
            "header_footer_min_page_ratio": 0.6,
            "strip_toc_lines": False,
            "ingest_pii_redaction": {"enabled": False, "entities": ["email", "phone", "credit_card", "ssn_id"], "custom_patterns": []},
            "extract_tables": True,
            "tabular_mode": "markdown_table",
            "ocr_mode": "scanned_only",
            "skip_blank_pages": True,
            "enrich_metadata": True,
            "min_chunk_tokens": 10,
            "min_alnum_ratio": 0.20,
            "deduplicate_chunks": True,
            "near_deduplicate_chunks": False,
            "simhash_max_hamming_distance": 3,
        },
        ingestion_config={"max_chunks_per_document": 1500, "max_ocr_pages": 30},
    )

    return {
        "civil-statutes": statutes_id,
        "philippine-jurisprudence": cases_id,
        "user-documents": user_docs_id,
    }


def ensure_api_key(vf_cur, workspace_id: str, owner_id: str, kb_ids: list[str], rotate: bool = False) -> str | None:
    if not rotate:
        vf_cur.execute(
            """
            SELECT id, key_prefix
            FROM public.api_keys
            WHERE workspace_id = %s::uuid
              AND name = 'civilex-backend-gateway-prod'
              AND revoked_at IS NULL
            LIMIT 1
            """,
            (workspace_id,),
        )
        if vf_cur.fetchone():
            return None

    raw_key = f"{API_KEY_PREFIX}{secrets.token_hex(32)}"
    key_prefix = raw_key[: len(API_KEY_PREFIX) + 8]
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    scopes = ["chat", "retrieve", "documents:read", "documents:write", "kbs:read", "ops:read"]

    vf_cur.execute(
        """
        UPDATE public.api_keys
           SET revoked_at = NOW()
         WHERE workspace_id = %s::uuid
           AND name = 'civilex-backend-gateway-prod'
           AND revoked_at IS NULL
        """,
        (workspace_id,),
    )
    vf_cur.execute(
        """
        INSERT INTO public.api_keys (
            workspace_id, created_by, name, key_prefix, key_hash,
            allowed_kb_ids, scopes, rate_limit_rpm
        )
        VALUES (%s::uuid, %s::uuid, %s, %s, %s, %s::uuid[], %s::text[], 300)
        """,
        (
            workspace_id,
            owner_id,
            "civilex-backend-gateway-prod",
            key_prefix,
            key_hash,
            kb_ids,
            scopes,
        ),
    )
    return raw_key


def migrate_articles(civ_conn, vf_conn, workspace_id: str, kb_id: str) -> int:
    with civ_conn.cursor(cursor_factory=RealDictCursor) as c_cur:
        c_cur.execute("SELECT article_id, article_number, hierarchy, content FROM public.civil_code_articles")
        articles_by_id = {r["article_id"]: dict(r) for r in c_cur.fetchall()}

        c_cur.execute(
            """
            SELECT article_id, case_uid
            FROM public.article_jurisprudence_relations
            ORDER BY CASE WHEN citation_type = 'family_code_explicit' THEN 0 ELSE 1 END
            """
        )
        cases_by_art: dict[str, list[str]] = defaultdict(list)
        for rel in c_cur.fetchall():
            if len(cases_by_art[rel["article_id"]]) < 6:
                cases_by_art[rel["article_id"]].append(rel["case_uid"])

        c_cur.execute(
            """
            SELECT chunk_id, parent_id, content, legal_topics, embedding::text AS embedding_txt
            FROM public.document_chunks
            WHERE parent_type = 'article' AND embedding IS NOT NULL
            ORDER BY chunk_id ASC
            """
        )
        article_chunks = c_cur.fetchall()

    ra_doc_id = str(uuid.uuid5(STATUTE_DOC_NAMESPACE, f"{kb_id}:RA386"))
    eo_doc_id = str(uuid.uuid5(STATUTE_DOC_NAMESPACE, f"{kb_id}:EO209"))

    ra_rows = []
    eo_rows = []
    for idx, ch in enumerate(article_chunks):
        pid = str(ch["parent_id"] or "")
        is_eo = pid.upper().startswith("EO209-")
        doc_id = eo_doc_id if is_eo else ra_doc_id
        art = articles_by_id.get(pid, {})
        hierarchy = art.get("hierarchy") if isinstance(art.get("hierarchy"), dict) else {}
        related = list(dict.fromkeys([*STATUTORY_COMPANION_GRAPH.get(pid, []), *cases_by_art.get(pid, [])]))[:12]
        meta = {
            "visibility": "public",
            "parent_type": "article",
            "article_id": pid,
            "article_number": str(art.get("article_number") or ""),
            "statute_code": "EO 209" if is_eo else "RA 386",
            "book_name": hierarchy.get("book_name") or "",
            "title_name": hierarchy.get("title_name") or "",
            "chapter_name": hierarchy.get("chapter_name") or "",
            "hierarchy": hierarchy,
            "related_ids": related,
        }
        chunk_pk = f"civilex_art_{kb_id[:8]}_{ch['chunk_id']}"
        content = str(ch["content"] or "")
        tok_est = max(1, len(content.split()))
        row_tuple = (
            chunk_pk,
            workspace_id,
            kb_id,
            doc_id,
            1,
            idx,
            content,
            tok_est,
            Json(meta),
            EMBEDDING_MODEL_ID,
            EMBEDDING_DIM,
            ch["embedding_txt"],
            "simple",
            "standard",
        )
        if is_eo:
            eo_rows.append(row_tuple)
        else:
            ra_rows.append(row_tuple)

    with vf_conn.cursor() as v_cur:
        for doc_id, fname, count in (
            (ra_doc_id, "Civil_Code_RA386.md", len(ra_rows)),
            (eo_doc_id, "Family_Code_EO209.md", len(eo_rows)),
        ):
            v_cur.execute(
                """
                INSERT INTO public.kb_documents (
                    id, workspace_id, kb_id, filename, mime_type,
                    storage_path, status, progress, chunk_count, metadata
                )
                VALUES (
                    %s::uuid, %s::uuid, %s::uuid, %s, 'text/markdown',
                    %s, 'ready', 100, %s, %s::jsonb
                )
                ON CONFLICT (id) DO UPDATE SET
                    chunk_count = EXCLUDED.chunk_count,
                    status = 'ready',
                    progress = 100
                """,
                (
                    doc_id,
                    workspace_id,
                    kb_id,
                    fname,
                    f"migrated://{workspace_id}/{kb_id}/{fname}",
                    count,
                    json.dumps({"visibility": "public", "parent_type": "article"}),
                ),
            )

        all_rows = ra_rows + eo_rows
        if all_rows:
            execute_values(
                v_cur,
                """
                INSERT INTO public.document_chunks (
                    chunk_id, workspace_id, kb_id, document_id, index_version,
                    chunk_index, content, token_count, metadata,
                    embedding_model_id, embedding_dim, embedding,
                    fts_language, chunk_role
                )
                VALUES %s
                ON CONFLICT (chunk_id) DO NOTHING
                """,
                all_rows,
                template="(%s, %s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s, %s::vector, %s, %s)",
                page_size=500,
            )
    vf_conn.commit()
    return len(ra_rows) + len(eo_rows)


def migrate_cases(civ_conn, vf_conn, workspace_id: str, kb_id: str, batch_size: int = 2000) -> int:
    with civ_conn.cursor(cursor_factory=RealDictCursor) as c_cur:
        c_cur.execute(
            """
            SELECT case_uid, title, gr_number, decision_date, source_url, content_summary
            FROM public.jurisprudence_cases
            """
        )
        cases = c_cur.fetchall()

        c_cur.execute("SELECT case_uid, article_id FROM public.article_jurisprudence_relations")
        arts_by_case: dict[str, list[str]] = defaultdict(list)
        for rel in c_cur.fetchall():
            if len(arts_by_case[rel["case_uid"]]) < 6:
                arts_by_case[rel["case_uid"]].append(rel["article_id"])

    case_meta_by_uid: dict[str, dict] = {}
    doc_id_by_uid: dict[str, str] = {}
    doc_rows = []
    for c in cases:
        uid = str(c["case_uid"])
        doc_id = str(uuid.uuid5(CASE_KB_DOC_NAMESPACE, f"{kb_id}:{uid}"))
        doc_id_by_uid[uid] = doc_id
        meta = {
            "visibility": "public",
            "parent_type": "case",
            "case_uid": uid,
            "title": c.get("title") or uid,
            "gr_number": c.get("gr_number") or "",
            "decision_date": c.get("decision_date") or "",
            "source_url": c.get("source_url") or "",
            "content_summary": c.get("content_summary") or "",
            "related_ids": arts_by_case.get(uid, []),
        }
        case_meta_by_uid[uid] = meta
        fname = f"{(c.get('gr_number') or uid).replace('/', '_')[:120]}.txt"
        doc_rows.append(
            (
                doc_id,
                workspace_id,
                kb_id,
                fname,
                "text/plain",
                f"migrated://{workspace_id}/{kb_id}/{uid}.txt",
                "ready",
                100,
                Json(meta),
            )
        )

    with vf_conn.cursor() as v_cur:
        execute_values(
            v_cur,
            """
            INSERT INTO public.kb_documents (
                id, workspace_id, kb_id, filename, mime_type,
                storage_path, status, progress, metadata
            )
            VALUES %s
            ON CONFLICT (id) DO NOTHING
            """,
            doc_rows,
            template="(%s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s)",
            page_size=1000,
        )
    vf_conn.commit()

    with vf_conn.cursor() as v_cur:
        v_cur.execute(
            "SELECT chunk_id FROM public.document_chunks WHERE kb_id = %s::uuid",
            (kb_id,),
        )
        existing_chunk_ids = {r[0] for r in v_cur.fetchall()}
    if existing_chunk_ids:
        print(f"Skipping {len(existing_chunk_ids)} already-migrated jurisprudence chunks.", flush=True)

    total_chunks = 0
    chunk_idx_by_doc: dict[str, int] = defaultdict(int)
    with civ_conn.cursor(name="civilex_case_chunks_cursor") as stream_cur:
        stream_cur.itersize = batch_size
        stream_cur.execute(
            """
            SELECT chunk_id, parent_id, content, embedding::text AS embedding_txt
            FROM public.document_chunks
            WHERE parent_type = 'case' AND embedding IS NOT NULL
            """
        )
        while True:
            batch = stream_cur.fetchmany(batch_size)
            if not batch:
                break
            insert_batch = []
            for ch_id, parent_id, content, emb_txt in batch:
                uid = str(parent_id or "")
                doc_id = doc_id_by_uid.get(uid)
                if not doc_id:
                    continue
                c_idx = chunk_idx_by_doc[doc_id]
                chunk_idx_by_doc[doc_id] = c_idx + 1
                target_chunk_id = f"civilex_case_{kb_id[:8]}_{ch_id}"
                if target_chunk_id in existing_chunk_ids:
                    continue
                meta = case_meta_by_uid[uid]
                text = str(content or "")
                insert_batch.append(
                    (
                        target_chunk_id,
                        workspace_id,
                        kb_id,
                        doc_id,
                        1,
                        c_idx,
                        text,
                        max(1, len(text.split())),
                        Json(meta),
                        EMBEDDING_MODEL_ID,
                        EMBEDDING_DIM,
                        emb_txt,
                        "simple",
                        "standard",
                    )
                )
            if insert_batch:
                with vf_conn.cursor() as v_cur:
                    execute_values(
                        v_cur,
                        """
                        INSERT INTO public.document_chunks (
                            chunk_id, workspace_id, kb_id, document_id, index_version,
                            chunk_index, content, token_count, metadata,
                            embedding_model_id, embedding_dim, embedding,
                            fts_language, chunk_role
                        )
                        VALUES %s
                        ON CONFLICT (chunk_id) DO NOTHING
                        """,
                        insert_batch,
                        template="(%s, %s::uuid, %s::uuid, %s::uuid, %s, %s, %s, %s, %s, %s, %s, %s::vector, %s, %s)",
                        page_size=250,
                    )
                vf_conn.commit()
                total_chunks += len(insert_batch)
                if total_chunks % 10000 < len(insert_batch):
                    print(f"Migrated {total_chunks} new jurisprudence chunks...", flush=True)

    with vf_conn.cursor() as v_cur:
        v_cur.execute(
            """
            UPDATE public.kb_documents d
               SET chunk_count = sub.cnt
              FROM (
                    SELECT document_id, COUNT(*)::int AS cnt
                    FROM public.document_chunks
                    WHERE kb_id = %s::uuid
                    GROUP BY document_id
                   ) sub
             WHERE d.id = sub.document_id
               AND d.kb_id = %s::uuid
            """,
            (kb_id, kb_id),
        )
    vf_conn.commit()
    return total_chunks


def main() -> int:
    parser = argparse.ArgumentParser(description="Bootstrap VectraForge KBs and migrate CIVILEX corpus.")
    parser.add_argument("--civilex-db", default=os.getenv("POSTGRES_DB_URL", "postgresql://postgres:postgres@localhost:54322/postgres"))
    parser.add_argument("--vf-db", default=os.getenv("VF_POSTGRES_DB_URL", "postgresql://postgres:postgres@localhost:54422/postgres"))
    parser.add_argument("--workspace-id", default=None)
    parser.add_argument("--lm-studio-url", default=os.getenv("LM_STUDIO_URL", "http://10.57.24.131:1234/v1"))
    parser.add_argument("--lm-studio-model", default=os.getenv("LM_STUDIO_MODEL", "gemma 4-e4b-civilex"))
    parser.add_argument("--skip-cases", action="store_true", help="Migrate statutes and bootstrap KBs only.")
    parser.add_argument("--rotate-api-key", action="store_true", help="Mint a fresh API key even if one exists.")
    parser.add_argument(
        "--fast-hnsw",
        action="store_true",
        help="Drop and rebuild idx_chunks_hnsw_768 with high maintenance_work_mem for fast 350k-row bulk load.",
    )
    args = parser.parse_args()

    civ_conn = psycopg2.connect(args.civilex_db)
    vf_conn = psycopg2.connect(args.vf_db)
    try:
        with vf_conn.cursor(cursor_factory=RealDictCursor) as vf_cur:
            ws = resolve_workspace(vf_cur, args.workspace_id)
            ws_id = str(ws["id"])
            llm_id = ensure_llm_connection(vf_cur, ws_id, args.lm_studio_url, args.lm_studio_model)
            kbs = bootstrap_kbs(vf_cur, ws_id, llm_id)
            raw_key = ensure_api_key(
                vf_cur,
                ws_id,
                str(ws["owner_id"]),
                list(kbs.values()),
                rotate=args.rotate_api_key,
            )
        vf_conn.commit()

        art_count = migrate_articles(civ_conn, vf_conn, ws_id, kbs["civil-statutes"])
        print(f"Migrated {art_count} statutory chunks to KB {kbs['civil-statutes']}.")

        case_count = 0
        if not args.skip_cases:
            if args.fast_hnsw:
                print("Dropping HNSW and GIN indexes for fast bulk load...", flush=True)
                vf_conn.autocommit = True
                with vf_conn.cursor() as vf_cur:
                    vf_cur.execute("DROP INDEX IF EXISTS public.idx_chunks_hnsw_768;")
                    vf_cur.execute("DROP INDEX IF EXISTS public.idx_chunks_fts;")
                    vf_cur.execute("DROP INDEX IF EXISTS public.idx_chunks_metadata;")
                vf_conn.autocommit = False

            case_count = migrate_cases(civ_conn, vf_conn, ws_id, kbs["philippine-jurisprudence"], batch_size=2000)
            print(f"Migrated {case_count} new jurisprudence chunks to KB {kbs['philippine-jurisprudence']}.", flush=True)

            if args.fast_hnsw:
                print("Rebuilding GIN and HNSW indexes with single-worker 256MB maintenance_work_mem...", flush=True)
                vf_conn.autocommit = True
                with vf_conn.cursor() as vf_cur:
                    vf_cur.execute("SET max_parallel_maintenance_workers = 0;")
                    vf_cur.execute("SET maintenance_work_mem = '256MB';")
                    vf_cur.execute(
                        """
                        CREATE INDEX IF NOT EXISTS idx_chunks_metadata
                            ON public.document_chunks USING gin (metadata jsonb_path_ops);
                        """
                    )
                    vf_cur.execute(
                        """
                        CREATE INDEX IF NOT EXISTS idx_chunks_fts
                            ON public.document_chunks USING gin (fts);
                        """
                    )
                    vf_cur.execute(
                        """
                        CREATE INDEX IF NOT EXISTS idx_chunks_hnsw_768
                            ON public.document_chunks USING hnsw ((embedding::vector(768)) vector_cosine_ops)
                            WITH (m = 16, ef_construction = 64)
                            WHERE embedding_dim = 768;
                        """
                    )
                vf_conn.autocommit = False

        vf_conn.autocommit = True
        with vf_conn.cursor() as vf_cur:
            vf_cur.execute("ANALYZE public.kb_documents;")
            vf_cur.execute("ANALYZE public.document_chunks;")

        print("\nCIVILEX VectraForge Env Configuration:")
        print("VECTRAFORGE_API_URL=http://127.0.0.1:4010")
        if raw_key:
            print(f"VECTRAFORGE_API_KEY={raw_key}")
        else:
            print("# VECTRAFORGE_API_KEY already exists (pass --rotate-api-key to generate a new key)")
        print(f"VF_KB_STATUTES_ID={kbs['civil-statutes']}")
        print(f"VF_KB_CASES_ID={kbs['philippine-jurisprudence']}")
        print(f"VF_KB_USER_DOCS_ID={kbs['user-documents']}")
        print(f"VF_DEFAULT_LLM_CONNECTION_ID={llm_id}")
        return 0
    finally:
        civ_conn.close()
        vf_conn.close()


if __name__ == "__main__":
    sys.exit(main())
