import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import {
  checkUserAccountStatus,
  evictUserFromAuthCache,
  setCachedUser,
} from '../src/middleware/auth.js';
import { PresenceService } from '../src/services/presence.js';
import systemRoutes from '../src/routes/system.js';

test('checkUserAccountStatus detects blocked and deleted users and evictUserFromAuthCache clears cached tokens', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  setCachedUser('tok-1', { id: userId, email: 'user@civilex.test' });
  setCachedUser('tok-2', { id: userId, email: 'user@civilex.test' });

  const bannedStatus = await checkUserAccountStatus(userId, {
    skipCache: true,
    queryFn: async () => ({
      rows: [{ id: userId, banned_until: new Date(Date.now() + 60_000).toISOString() }],
    }),
  });
  assert.equal(bannedStatus.exists, true);
  assert.equal(bannedStatus.banned, true);

  const deletedStatus = await checkUserAccountStatus(userId, {
    skipCache: true,
    queryFn: async () => ({ rows: [] }),
  });
  assert.equal(deletedStatus.exists, false);
  assert.equal(deletedStatus.banned, false);

  const evicted = evictUserFromAuthCache(userId);
  assert.equal(evicted, 2);
  assert.equal(evictUserFromAuthCache(userId), 0);
});

test('internal presence and revoke endpoints enforce X-Civilex-Control-Key and evict live user state', async () => {
  const prevKey = process.env.CIVILEX_INTERNAL_CONTROL_KEY;
  delete process.env.CIVILEX_INTERNAL_CONTROL_KEY;

  const app = express();
  app.use(express.json());
  app.use('/api/system', systemRoutes);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const userId = '22222222-2222-4222-8222-222222222222';

  try {
    const unconfigured = await fetch(`${baseUrl}/api/system/internal/presence`);
    assert.equal(unconfigured.status, 503);

    process.env.CIVILEX_INTERNAL_CONTROL_KEY = 'civilex-control-test-secret';

    const wrongKey = await fetch(`${baseUrl}/api/system/internal/presence`, {
      headers: { 'x-civilex-control-key': 'wrong' },
    });
    assert.equal(wrongKey.status, 403);

    PresenceService.touch({ id: userId, email: 'online@civilex.test', user_metadata: { full_name: 'Online User' } }, null, 'Chat');
    setCachedUser('tok-online', { id: userId, email: 'online@civilex.test' });

    const okPresence = await fetch(`${baseUrl}/api/system/internal/presence`, {
      headers: { 'x-civilex-control-key': 'civilex-control-test-secret' },
    });
    assert.equal(okPresence.status, 200);
    const presenceJson = await okPresence.json();
    assert.ok(presenceJson.users.some((u) => u.userId === userId));

    const badUuid = await fetch(`${baseUrl}/api/system/internal/users/not-a-uuid/revoke`, {
      method: 'POST',
      headers: { 'x-civilex-control-key': 'civilex-control-test-secret' },
    });
    assert.equal(badUuid.status, 400);

    const revokeResp = await fetch(`${baseUrl}/api/system/internal/users/${userId}/revoke`, {
      method: 'POST',
      headers: { 'x-civilex-control-key': 'civilex-control-test-secret' },
    });
    assert.equal(revokeResp.status, 200);
    const revokeJson = await revokeResp.json();
    assert.equal(revokeJson.ok, true);
    assert.equal(revokeJson.evicted_tokens, 1);

    const afterRevoke = await fetch(`${baseUrl}/api/system/internal/presence`, {
      headers: { 'x-civilex-control-key': 'civilex-control-test-secret' },
    });
    const afterJson = await afterRevoke.json();
    assert.equal(afterJson.users.some((u) => u.userId === userId), false);
  } finally {
    if (prevKey === undefined) delete process.env.CIVILEX_INTERNAL_CONTROL_KEY;
    else process.env.CIVILEX_INTERNAL_CONTROL_KEY = prevKey;
    await new Promise((resolve) => server.close(resolve));
  }
});
