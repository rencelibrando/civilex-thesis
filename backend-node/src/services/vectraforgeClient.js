import pg from 'pg';

const { Pool } = pg;

let vfPool = null;

export function getVectraForgeConfig() {
  return {
    apiUrl: (process.env.VECTRAFORGE_API_URL || 'http://127.0.0.1:4010').replace(/\/$/, ''),
    apiKey: (process.env.VECTRAFORGE_API_KEY || '').trim(),
    kbStatutesId: (process.env.VF_KB_STATUTES_ID || '').trim(),
    kbCasesId: (process.env.VF_KB_CASES_ID || '').trim(),
    kbUserDocsId: (process.env.VF_KB_USER_DOCS_ID || '').trim(),
    defaultLlmConnectionId: (process.env.VF_DEFAULT_LLM_CONNECTION_ID || '').trim() || null,
    vfDbUrl:
      (process.env.VF_POSTGRES_DB_URL || '').trim() ||
      'postgresql://postgres:postgres@localhost:54422/postgres',
  };
}

export function isVectraForgeEnabled() {
  const cfg = getVectraForgeConfig();
  return Boolean(cfg.apiKey && cfg.kbStatutesId);
}

function getVfDbPool() {
  if (!vfPool) {
    const cfg = getVectraForgeConfig();
    vfPool = new Pool({
      connectionString: cfg.vfDbUrl,
      max: 8,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    vfPool.on('error', (err) => {
      console.warn('[VectraForgeDBPool] Notice:', err.message);
    });
  }
  return vfPool;
}

export async function vfFetch(pathname, options = {}) {
  const cfg = getVectraForgeConfig();
  if (!cfg.apiKey) {
    const err = new Error('VECTRAFORGE_API_KEY is not configured.');
    err.status = 503;
    throw err;
  }

  const headers = {
    Authorization: `Bearer ${cfg.apiKey}`,
    ...(options.headers || {}),
  };
  const timeoutMs = Number(options.timeoutMs || 30000);
  const timeoutSignal = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null;
  const combinedSignal =
    options.signal && timeoutSignal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : options.signal || timeoutSignal;

  return fetch(`${cfg.apiUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body,
    signal: combinedSignal,
  });
}

export async function vfChatStream({
  kbIds,
  query,
  history = [],
  metadataFilter = null,
  kbFilters = null,
  userContext = null,
  llmConnectionId = null,
  bypassCache = false,
  endUser = null,
  signal,
}) {
  const headers = { 'Content-Type': 'application/json' };
  if (endUser?.id) headers['x-end-user-id'] = `ext:${endUser.id}`;
  if (endUser?.name) headers['x-user-name'] = encodeURIComponent(String(endUser.name));
  if (endUser?.email) headers['x-user-email'] = String(endUser.email);

  const payload = {
    kb_ids: kbIds,
    query,
    stream: true,
    include_citations: true,
    history,
    bypass_cache: Boolean(bypassCache),
    ...(metadataFilter ? { metadata_filter: metadataFilter } : {}),
    ...(kbFilters ? { kb_filters: kbFilters } : {}),
    ...(userContext ? { user_context: userContext } : {}),
    ...(llmConnectionId ? { llm_connection_id: llmConnectionId } : {}),
  };

  return vfFetch('/v1/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 300000,
  });
}

export async function vfUploadDocument({
  kbId,
  buffer,
  filename,
  mimeType,
  metadata = {},
  replace = false,
}) {
  const form = new FormData();
  const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
  form.append('file', blob, filename);
  form.append('metadata', JSON.stringify(metadata));

  const query = replace ? '?replace=true' : '';
  const res = await vfFetch(`/v1/kbs/${encodeURIComponent(kbId)}/documents${query}`, {
    method: 'POST',
    body: form,
    timeoutMs: 60000,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `VectraForge upload failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

export async function vfGetDocument({ kbId, documentId }) {
  const res = await vfFetch(
    `/v1/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(documentId)}`,
    { method: 'GET', timeoutMs: 15000 }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `VectraForge document fetch failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function vfDeleteDocument({ kbId, documentId }) {
  const res = await vfFetch(
    `/v1/kbs/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(documentId)}`,
    { method: 'DELETE', timeoutMs: 20000 }
  );
  if (!res.ok && res.status !== 404) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || `VectraForge delete failed (${res.status})`);
  }
}

export async function vfListLlmConnections() {
  const res = await vfFetch('/v1/llm-connections', { method: 'GET', timeoutMs: 10000 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `VectraForge LLM list failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return Array.isArray(data?.connections) ? data.connections : [];
}

export async function vfGetJobsSummary() {
  const res = await vfFetch('/v1/jobs/summary', { method: 'GET', timeoutMs: 10000 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `VectraForge jobs summary failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function vfFetchChunkMetadataMap(chunkIds) {
  const cleanIds = [...new Set((chunkIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (cleanIds.length === 0) return new Map();
  try {
    const pool = getVfDbPool();
    const { rows } = await pool.query(
      `SELECT chunk_id, metadata, content
         FROM public.document_chunks
        WHERE chunk_id = ANY($1::text[])`,
      [cleanIds]
    );
    const map = new Map();
    for (const row of rows) {
      map.set(String(row.chunk_id), {
        metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
        content: typeof row.content === 'string' ? row.content : '',
      });
    }
    return map;
  } catch (err) {
    console.warn('[VectraForge] Chunk metadata lookup skipped:', err.message);
    return new Map();
  }
}
