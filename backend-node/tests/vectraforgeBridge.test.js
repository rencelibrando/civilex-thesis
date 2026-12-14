import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFederatedTarget,
  buildVectraForgeUserContext,
  mapLegalAnalytics,
  mapVectraForgeCitation,
  parseMetaLine,
} from '../src/routes/chat.js';

test('parseMetaLine extracts domain, target, and mode and strips tag', () => {
  const parsed = parseMetaLine('[[META:domain=other_legal;target=Labor Law;mode=refusal]]\nHello citizen');
  assert.ok(parsed);
  assert.deepEqual(parsed.meta, {
    domain: 'other_legal',
    target: 'Labor Law',
    mode: 'refusal',
  });
  assert.equal(parsed.strippedRemainder, 'Hello citizen');

  const noTag = parseMetaLine('Normal response line');
  assert.equal(noTag, null);
});

test('buildFederatedTarget enforces public-only or private user+doc isolation', () => {
  process.env.VF_KB_STATUTES_ID = 'kb-statutes';
  process.env.VF_KB_CASES_ID = 'kb-cases';
  process.env.VF_KB_USER_DOCS_ID = 'kb-docs';

  const publicOnly = buildFederatedTarget({ documentId: null, userId: 'user-1' });
  assert.deepEqual(publicOnly.kbIds, ['kb-statutes', 'kb-cases']);
  assert.equal(publicOnly.metadataFilter, null);
  assert.equal(publicOnly.kbFilters, null);

  const withDoc = buildFederatedTarget({ documentId: 'doc-99', userId: 'user-1' });
  assert.deepEqual(withDoc.kbIds, ['kb-statutes', 'kb-cases', 'kb-docs']);
  assert.equal(withDoc.metadataFilter, null);
  assert.deepEqual(withDoc.kbFilters, {
    'kb-docs': {
      $and: [
        { external_user_id: { $eq: 'user-1' } },
        { civilex_document_id: { $eq: 'doc-99' } },
      ],
    },
  });
});

test('buildVectraForgeUserContext formats citizen name and canvas review hints', () => {
  const ctx = buildVectraForgeUserContext({
    userName: 'Juan Dela Cruz',
    documentId: 'doc-1',
    documentName: 'Lease.pdf',
    autoAnalyze: false,
    canvasMode: true,
    selectedText: 'Lessee shall pay monthly rent.',
  });
  assert.ok(ctx.includes('Citizen first name: Juan'));
  assert.ok(ctx.includes('Active uploaded document: "Lease.pdf"'));
  assert.ok(ctx.includes('canvas_mode: true'));
  assert.ok(ctx.includes('Lessee shall pay monthly rent.'));
});

test('mapVectraForgeCitation enriches statutory and case metadata', () => {
  const chunkMetaMap = new Map([
    [
      'c-1',
      {
        metadata: {
          parent_type: 'article',
          article_id: 'RA386-ART1191',
          article_number: '1191',
        },
        content: 'The power to rescind obligations is implied in reciprocal ones.',
      },
    ],
  ]);
  const mapped = mapVectraForgeCitation(
    {
      chunk_id: 'c-1',
      document_id: 'd-1',
      filename: 'Civil_Code_RA386.md',
      kb_id: 'kb-statutes',
      kb_name: 'civil-statutes',
      similarity: 0.875,
      excerpt: 'short excerpt',
    },
    chunkMetaMap
  );
  assert.equal(mapped.parent_type, 'article');
  assert.equal(mapped.parent_id, 'RA386-ART1191');
  assert.equal(mapped.suitability_percent, 87.5);
  assert.equal(mapped.content, 'The power to rescind obligations is implied in reciprocal ones.');
});

test('mapLegalAnalytics maps civil grounded and out-of-domain states', () => {
  const out = mapLegalAnalytics({ grounding_score: 90, grounding_status: 'grounded' }, { domain: 'other_legal', target: 'Labor Law' }, []);
  assert.equal(out.is_out_of_domain, true);
  assert.equal(out.nli_status, 'Out of Domain');
  assert.equal(out.target_domain, 'Labor Law');

  const civil = mapLegalAnalytics(
    { grounding_score: 92.5, grounding_status: 'grounded', model_id: 'gemma', grounding_verdicts: [{ claim: 'c1', verdict: 'entailed', rationale: 'ok' }] },
    { domain: 'civil', target: null },
    [{ suitability_percent: 88.2 }]
  );
  assert.equal(civil.is_out_of_domain, false);
  assert.equal(civil.nli_status, 'Grounded');
  assert.equal(civil.nli_score, 92.5);
  assert.equal(civil.top_article_score, 88.2);
});
