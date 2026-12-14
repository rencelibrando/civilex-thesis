import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { dbPool } from '../services/db.js';
import { PresenceService } from '../services/presence.js';
import {
  getVectraForgeConfig,
  isVectraForgeEnabled,
  vfChatStream,
  vfFetchChunkMetadataMap,
} from '../services/vectraforgeClient.js';

const router = express.Router();

// Track active SSE streams by sessionId and VectraForge jobId for /api/chat/cancel
const activeStreamsBySession = new Map();
const activeStreamsByJob = new Map();

const META_TAG_RE = /^\s*\[\[META:([^\]]+)\]\]\s*\n?/;

export function parseMetaLine(line) {
  const match = String(line || '').match(META_TAG_RE);
  if (!match) return null;
  const result = { domain: 'civil', target: null, mode: 'civil_analysis' };
  const parts = match[1].split(';');
  for (const part of parts) {
    const [rawKey, ...rest] = part.split('=');
    const key = String(rawKey || '').trim().toLowerCase();
    const val = rest.join('=').trim();
    if (!key || !val) continue;
    if (key === 'domain') result.domain = val.toLowerCase();
    else if (key === 'target') result.target = val.toLowerCase() === 'none' ? null : val;
    else if (key === 'mode') result.mode = val.toLowerCase();
  }
  return { meta: result, strippedRemainder: String(line).slice(match[0].length) };
}

export function buildVectraForgeUserContext({
  userName,
  documentId,
  documentName,
  autoAnalyze,
  canvasMode,
  selectedText,
  clarificationContext,
}) {
  const lines = [];
  const firstName = String(userName || '').trim().split(/\s+/)[0];
  if (firstName) {
    lines.push(`Citizen first name: ${firstName}`);
  }
  if (documentId) {
    lines.push(`Active uploaded document: "${documentName || 'Uploaded Document'}" (document_id=${documentId})`);
    lines.push(`mode_hint: ${autoAnalyze ? 'document_review (auto_analyze=true, provide automatic initial review)' : 'document_review'}`);
    if (canvasMode || selectedText) {
      lines.push('canvas_mode: true (include a ```proposed_clause block with the revised clause text)');
    }
    if (selectedText && String(selectedText).trim()) {
      lines.push(`Target clause to revise: "${String(selectedText).trim().slice(0, 500)}"`);
    }
  }
  if (clarificationContext && typeof clarificationContext === 'object') {
    const summary = JSON.stringify(clarificationContext).slice(0, 400);
    if (summary && summary !== '{}') {
      lines.push(`User clarification details: ${summary}`);
    }
  }
  return lines.join('\n').slice(0, 1450) || null;
}

export function buildFederatedTarget({ documentId, userId }) {
  const cfg = getVectraForgeConfig();
  const kbIds = [cfg.kbStatutesId, cfg.kbCasesId].filter(Boolean);
  let kbFilters = null;

  if (documentId && cfg.kbUserDocsId) {
    kbIds.push(cfg.kbUserDocsId);
    kbFilters = {
      [cfg.kbUserDocsId]: {
        $and: [
          { external_user_id: { $eq: String(userId) } },
          { civilex_document_id: { $eq: String(documentId) } },
        ],
      },
    };
  }
  return { kbIds, metadataFilter: null, kbFilters };
}

export function mapVectraForgeCitation(cit, chunkMetaMap) {
  const enriched = chunkMetaMap.get(String(cit.chunk_id)) || { metadata: {}, content: '' };
  const meta = enriched.metadata || {};
  const kbName = String(cit.kb_name || '').toLowerCase();
  const parentType =
    meta.parent_type ||
    (kbName.includes('user') ? 'user_document' : kbName.includes('juris') ? 'case' : 'article');
  const parentId =
    meta.article_id || meta.case_uid || meta.civilex_document_id || cit.document_id || cit.chunk_id;
  const pct = Math.round(Math.max(0, Math.min(1, Number(cit.similarity) || 0)) * 1000) / 10;

  return {
    chunk_id: cit.chunk_id,
    id: cit.chunk_id,
    parent_type: parentType,
    parent_id: parentId,
    title: meta.title || cit.filename || parentId,
    content: enriched.content || cit.excerpt || '',
    suitability_percent: pct,
    display_suitability: pct,
    is_in_context: true,
    rank_status: 'active',
    article_number: meta.article_number || undefined,
    metadata: {
      ...meta,
      kb_id: cit.kb_id || undefined,
      kb_name: cit.kb_name || undefined,
      page_number: cit.page_number ?? undefined,
      section_heading: cit.section_heading ?? undefined,
    },
  };
}

export function mapLegalAnalytics(ragAnalytics, meta, citations) {
  const domain = meta?.domain || 'civil';
  const isOutOfDomain = domain !== 'civil';
  const domainCategory =
    domain === 'other_legal' ? 'other_legal' : isOutOfDomain ? 'non_legal' : 'civil';

  if (isOutOfDomain) {
    return {
      nli_score: null,
      nli_status: 'Out of Domain',
      top_article_score: 0,
      is_document_legal: null,
      is_out_of_domain: true,
      domain_category: domainCategory,
      target_domain: meta?.target || (domainCategory === 'other_legal' ? 'Specialized Philippine Law' : null),
    };
  }

  const rawStatus = String(ragAnalytics?.grounding_status || '').toLowerCase();
  const score =
    ragAnalytics?.grounding_score !== null && ragAnalytics?.grounding_score !== undefined
      ? Number(ragAnalytics.grounding_score)
      : null;
  let nliStatus = 'Unverified';
  if (rawStatus === 'grounded') nliStatus = 'Grounded';
  else if (rawStatus === 'skipped' && (score === null || score >= 75)) nliStatus = 'Grounded';

  const topScore = citations.reduce(
    (max, item) => Math.max(max, Number(item.suitability_percent) || 0),
    0
  );

  const verdicts = Array.isArray(ragAnalytics?.grounding_verdicts)
    ? ragAnalytics.grounding_verdicts.slice(0, 12).map((v) => ({
        claim: String(v.claim || '').slice(0, 240),
        verdict: v.verdict || 'neutral',
        rationale: String(v.rationale || '').slice(0, 240),
      }))
    : [];

  return {
    nli_score: score,
    nli_status: nliStatus,
    nli_engine: ragAnalytics?.model_id ? `vectraforge:${ragAnalytics.model_id}` : 'vectraforge',
    nli_verdicts: verdicts,
    top_article_score: topScore,
    is_document_legal: null,
    is_out_of_domain: false,
    domain_category: 'civil',
    target_domain: null,
  };
}

function writeSse(res, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function loadSessionContext(sessionId, userId) {
  if (!sessionId) return { owned: false, history: [], priorCitations: [] };
  const sessRes = await dbPool.query(
    `SELECT id, user_id FROM public.chat_sessions WHERE id = $1::uuid LIMIT 1`,
    [sessionId]
  );
  const sess = sessRes.rows[0];
  if (!sess || String(sess.user_id) !== String(userId)) {
    return { owned: false, history: [], priorCitations: [] };
  }

  const msgRes = await dbPool.query(
    `SELECT role, content, citations, created_at
       FROM public.chat_messages
      WHERE session_id = $1::uuid
      ORDER BY created_at DESC
      LIMIT 12`,
    [sessionId]
  );
  const ordered = [...msgRes.rows].reverse();
  const history = ordered
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: String(m.content || '') }))
    .filter((m) => m.content.trim().length > 0);

  const priorCitations = [];
  const seenKeys = new Set();
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const cits = Array.isArray(ordered[i].citations) ? ordered[i].citations : [];
    for (const c of cits) {
      const key = String(c?.parent_id || c?.chunk_id || '');
      if (key && !seenKeys.has(key)) {
        seenKeys.add(key);
        priorCitations.push({ ...c, is_in_context: true, rank_status: 'retained' });
      }
    }
  }
  return { owned: true, history, priorCitations: priorCitations.slice(0, 12) };
}

async function persistUserTurn(sessionId, queryText) {
  if (!sessionId || !queryText) return;
  const trimmed = queryText.trim();
  if (!trimmed) return;
  const latestRes = await dbPool.query(
    `SELECT role, content, created_at
       FROM public.chat_messages
      WHERE session_id = $1::uuid
      ORDER BY created_at DESC
      LIMIT 1`,
    [sessionId]
  );
  const latest = latestRes.rows[0];
  if (
    latest &&
    latest.role === 'user' &&
    String(latest.content || '').trim() === trimmed &&
    Date.now() - new Date(latest.created_at).getTime() < 15000
  ) {
    return;
  }
  await dbPool.query(
    `INSERT INTO public.chat_messages (session_id, role, content) VALUES ($1::uuid, 'user', $2)`,
    [sessionId, trimmed]
  );
}

async function persistAssistantTurn(sessionId, content, citations, legalAnalytics) {
  if (!sessionId || !String(content || '').trim()) return;
  await dbPool.query(
    `INSERT INTO public.chat_messages (session_id, role, content, citations, legal_analytics)
     VALUES ($1::uuid, 'assistant', $2, $3::jsonb, $4::jsonb)`,
    [sessionId, content, JSON.stringify(citations || []), JSON.stringify(legalAnalytics || null)]
  );
}

async function resolveUserLlmConnection(userId, requestedConnId) {
  if (typeof requestedConnId === 'string' && requestedConnId.trim()) {
    return requestedConnId.trim();
  }
  try {
    const { rows } = await dbPool.query(
      `SELECT preferred_llm_connection_id FROM public.profiles WHERE id = $1::uuid LIMIT 1`,
      [userId]
    );
    if (rows[0]?.preferred_llm_connection_id) {
      return String(rows[0].preferred_llm_connection_id);
    }
  } catch (err) {
    console.warn('[Chat] Could not read preferred_llm_connection_id:', err.message);
  }
  return getVectraForgeConfig().defaultLlmConnectionId;
}

router.post('/', requireAuth, async (req, res) => {
  if (!isVectraForgeEnabled()) {
    return res.status(503).json({
      error: 'VectraForge integration is not configured on the gateway.',
    });
  }

  const userId = req.user.id;
  const userEmail = req.user.email || '';
  const userName =
    req.user.user_metadata?.full_name || (userEmail ? userEmail.split('@')[0] : 'Citizen');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
  const sessionId = typeof body.session_id === 'string' ? body.session_id.trim() : null;
  const documentId = typeof body.document_id === 'string' ? body.document_id.trim() : null;
  const documentName = typeof body.document_name === 'string' ? body.document_name.trim() : null;
  const autoAnalyze = Boolean(body.auto_analyze && documentId);
  const canvasMode = Boolean(body.canvas_mode);
  const selectedText = typeof body.selected_text === 'string' ? body.selected_text : null;

  if (!autoAnalyze && !rawQuery) {
    return res.status(400).json({ error: 'Query cannot be empty.' });
  }

  const effectiveQuery = autoAnalyze
    ? `Provide an automatic initial legal review and plain-language summary of my uploaded document "${documentName || 'Uploaded Document'}".`
    : rawQuery;

  try {
    PresenceService.touch(req.user, req, 'Running Legal Query');
  } catch (_) {}

  let sessionCtx = { owned: false, history: [], priorCitations: [] };
  if (sessionId) {
    try {
      sessionCtx = await loadSessionContext(sessionId, userId);
      if (sessionCtx.owned && !autoAnalyze && rawQuery) {
        await persistUserTurn(sessionId, rawQuery);
      }
    } catch (err) {
      console.warn('[Chat] Session load warning:', err.message);
    }
  }

  const clientHistory = Array.isArray(body.history)
    ? body.history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m) => ({ role: m.role, content: m.content }))
    : [];
  const mergedHistory = sessionCtx.history.length > 0 ? sessionCtx.history : clientHistory;
  const llmConnectionId = await resolveUserLlmConnection(userId, body.llm_connection_id);
  const { kbIds, metadataFilter, kbFilters } = buildFederatedTarget({ documentId, userId });
  const userContext = buildVectraForgeUserContext({
    userName,
    documentId,
    documentName,
    autoAnalyze,
    canvasMode,
    selectedText,
    clarificationContext: body.clarification_context,
  });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const controller = new AbortController();
  const streamMeta = { controller, userId, jobId: null };
  if (sessionId) activeStreamsBySession.set(sessionId, streamMeta);

  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.on('close', onClose);

  try {
    const upstream = await vfChatStream({
      kbIds,
      query: effectiveQuery,
      history: mergedHistory,
      metadataFilter,
      kbFilters,
      userContext,
      llmConnectionId,
      bypassCache: Boolean(documentId),
      endUser: { id: userId, name: userName, email: userEmail },
      signal: controller.signal,
    });

    if (!upstream.ok || !upstream.body) {
      const errData = await upstream.json().catch(() => ({}));
      const msg = errData?.error || `VectraForge RAG returned HTTP ${upstream.status}`;
      writeSse(res, { type: 'error', message: msg });
      writeSse(res, { type: 'done' });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';

    let metaParsed = false;
    let metaBuffer = '';
    let parsedMeta = { domain: 'civil', target: null, mode: 'civil_analysis' };
    let pendingCitations = null;
    let emittedCitations = [];
    let fullResponseText = '';
    let finalAnalytics = null;
    let emittedDone = false;

    const flushPendingCitations = () => {
      if (pendingCitations === null) return;
      if (parsedMeta.domain !== 'civil') {
        emittedCitations = [];
        writeSse(res, { type: 'citations', data: [] });
        writeSse(res, { type: 'accumulated_citations', data: sessionCtx.priorCitations });
      } else {
        emittedCitations = pendingCitations;
        const seen = new Set(emittedCitations.map((c) => c.parent_id || c.chunk_id));
        const retained = sessionCtx.priorCitations.filter((c) => !seen.has(c.parent_id || c.chunk_id));
        writeSse(res, { type: 'citations', data: emittedCitations });
        writeSse(res, { type: 'accumulated_citations', data: [...emittedCitations, ...retained] });
      }
      pendingCitations = null;
    };

    const emitVisibleText = (chunk) => {
      if (!chunk) return;
      flushPendingCitations();
      fullResponseText += chunk;
      writeSse(res, { type: 'text', text: chunk });
    };

    const handleTextDelta = (delta) => {
      if (metaParsed) {
        emitVisibleText(delta);
        return;
      }
      metaBuffer += delta;
      const newlineIdx = metaBuffer.indexOf('\n');
      if (newlineIdx !== -1) {
        const firstLine = metaBuffer.slice(0, newlineIdx + 1);
        const rest = metaBuffer.slice(newlineIdx + 1);
        const parsed = parseMetaLine(firstLine);
        if (parsed) {
          parsedMeta = parsed.meta;
          metaParsed = true;
          emitVisibleText(`${parsed.strippedRemainder}${rest}`.replace(/^\n+/, ''));
        } else {
          metaParsed = true;
          emitVisibleText(metaBuffer);
        }
        metaBuffer = '';
      } else if (metaBuffer.length > 220 && !metaBuffer.trimStart().startsWith('[[')) {
        metaParsed = true;
        emitVisibleText(metaBuffer);
        metaBuffer = '';
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const frames = sseBuffer.split('\n\n');
      sseBuffer = frames.pop() || '';

      for (const frame of frames) {
        const dataLines = frame
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6).trim());
        if (dataLines.length === 0) continue;

        let evt;
        try {
          evt = JSON.parse(dataLines.join('\n'));
        } catch {
          continue;
        }

        if (evt.type === 'job' && evt.job_id) {
          streamMeta.jobId = evt.job_id;
          activeStreamsByJob.set(evt.job_id, streamMeta);
          writeSse(res, { type: 'job', job_id: evt.job_id });
        } else if (evt.type === 'status') {
          const mappedStage = evt.stage === 'nli_grounding' ? 'evaluating_nli' : evt.stage;
          writeSse(res, { type: 'status', stage: mappedStage, message: evt.message || '' });
        } else if (evt.type === 'citations') {
          const rawCits = Array.isArray(evt.data) ? evt.data : [];
          const chunkMetaMap = await vfFetchChunkMetadataMap(rawCits.map((c) => c.chunk_id));
          pendingCitations = rawCits.map((c) => mapVectraForgeCitation(c, chunkMetaMap));
          if (metaParsed) flushPendingCitations();
        } else if (evt.type === 'text' && evt.text) {
          handleTextDelta(evt.text);
        } else if (evt.type === 'rag_analytics') {
          if (!metaParsed && metaBuffer) {
            const parsed = parseMetaLine(metaBuffer);
            if (parsed) {
              parsedMeta = parsed.meta;
              metaParsed = true;
              emitVisibleText(parsed.strippedRemainder);
            } else {
              metaParsed = true;
              emitVisibleText(metaBuffer);
            }
            metaBuffer = '';
          }
          flushPendingCitations();
          finalAnalytics = mapLegalAnalytics(evt.data, parsedMeta, emittedCitations);
          writeSse(res, { type: 'legal_analytics', data: finalAnalytics });
        } else if (evt.type === 'error') {
          writeSse(res, { type: 'error', message: evt.message || 'An error occurred.' });
        } else if (evt.type === 'end') {
          if (!metaParsed && metaBuffer) {
            const parsed = parseMetaLine(metaBuffer);
            metaParsed = true;
            emitVisibleText(parsed ? parsed.strippedRemainder : metaBuffer);
            metaBuffer = '';
          }
          flushPendingCitations();
          if (sessionCtx.owned && fullResponseText.trim()) {
            await persistAssistantTurn(sessionId, fullResponseText, emittedCitations, finalAnalytics);
          }
          writeSse(res, { type: 'done' });
          emittedDone = true;
        }
      }
    }

    if (!emittedDone) {
      if (sessionCtx.owned && fullResponseText.trim()) {
        await persistAssistantTurn(sessionId, fullResponseText, emittedCitations, finalAnalytics);
      }
      writeSse(res, { type: 'done' });
    }
    res.end();
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.error('[Chat Bridge Error]:', err.message);
      writeSse(res, {
        type: 'error',
        message: 'The AI legal engine is currently unavailable. Please try again.',
      });
    }
    if (!res.writableEnded) {
      writeSse(res, { type: 'done' });
      res.end();
    }
  } finally {
    req.off('close', onClose);
    if (sessionId && activeStreamsBySession.get(sessionId) === streamMeta) {
      activeStreamsBySession.delete(sessionId);
    }
    if (streamMeta.jobId && activeStreamsByJob.get(streamMeta.jobId) === streamMeta) {
      activeStreamsByJob.delete(streamMeta.jobId);
    }
  }
});

router.post('/cancel', requireAuth, async (req, res) => {
  const userId = req.user.id;
  const sessionId = typeof req.body?.session_id === 'string' ? req.body.session_id.trim() : null;
  const jobId = typeof req.body?.job_id === 'string' ? req.body.job_id.trim() : null;
  const entry =
    (jobId && activeStreamsByJob.get(jobId)) ||
    (sessionId && activeStreamsBySession.get(sessionId));

  if (entry && String(entry.userId) === String(userId)) {
    entry.controller.abort();
    return res.json({ status: 'cancelled' });
  }
  return res.json({ status: 'not_found' });
});

router.get('/stream/active', requireAuth, (req, res) => {
  const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id.trim() : '';
  const entry = sessionId ? activeStreamsBySession.get(sessionId) : null;
  if (entry && String(entry.userId) === String(req.user.id) && entry.jobId) {
    return res.json({ active: true, job_id: entry.jobId });
  }
  return res.json({ active: false });
});

router.get('/stream/:jobId', requireAuth, (req, res) => {
  return res.status(404).json({ error: 'Stream expired or completed' });
});

export default router;
