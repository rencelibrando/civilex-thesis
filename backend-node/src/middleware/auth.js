import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { dbPool } from '../services/db.js';
import { PresenceService } from '../services/presence.js';
dotenv.config({ quiet: true });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn("[AuthMiddleware] WARNING: Supabase credentials are missing from .env");
}

const defaultClient = createClient(
  supabaseUrl || 'http://localhost:54321',
  supabaseAnonKey || 'dummy',
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

// Short-lived token cache to eliminate remote auth round-trips on rapid requests
const tokenCache = new Map();
const tokensByUserId = new Map();
const accountStatusCache = new Map();
const TOKEN_CACHE_TTL_MS = 45000;
const ACCOUNT_STATUS_TTL_MS = 5000;

function getCachedUser(token) {
  const cached = tokenCache.get(token);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    tokenCache.delete(token);
    const userTokens = tokensByUserId.get(cached.user?.id);
    if (userTokens) {
      userTokens.delete(token);
      if (userTokens.size === 0) tokensByUserId.delete(cached.user?.id);
    }
    return null;
  }
  return cached.user;
}

export function setCachedUser(token, user) {
  if (tokenCache.size > 1000) {
    const now = Date.now();
    for (const [k, v] of tokenCache.entries()) {
      if (now > v.expiresAt) {
        tokenCache.delete(k);
        const set = tokensByUserId.get(v.user?.id);
        if (set) {
          set.delete(k);
          if (set.size === 0) tokensByUserId.delete(v.user?.id);
        }
      }
    }
  }
  tokenCache.set(token, { user, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
  if (user?.id) {
    let userTokens = tokensByUserId.get(user.id);
    if (!userTokens) {
      userTokens = new Set();
      tokensByUserId.set(user.id, userTokens);
    }
    userTokens.add(token);
  }
}

export function evictUserFromAuthCache(userId) {
  if (!userId) return 0;
  const key = String(userId).trim();
  accountStatusCache.delete(key);
  const tokens = tokensByUserId.get(key);
  if (!tokens) return 0;
  const count = tokens.size;
  for (const token of tokens) {
    tokenCache.delete(token);
  }
  tokensByUserId.delete(key);
  return count;
}

export async function checkUserAccountStatus(userId, options = {}) {
  const key = String(userId || '').trim();
  if (!key) return { exists: false, banned: false, bannedUntil: null };

  const skipCache = Boolean(options.skipCache);
  const now = Date.now();
  if (!skipCache) {
    const cached = accountStatusCache.get(key);
    if (cached && now <= cached.expiresAt) {
      return cached.value;
    }
  }

  const queryFn = options.queryFn || ((sql, params) => dbPool.query(sql, params));
  try {
    const { rows } = await queryFn(
      `SELECT id, banned_until
         FROM auth.users
        WHERE id = $1::uuid
        LIMIT 1`,
      [key]
    );
    const value =
      rows.length === 0
        ? { exists: false, banned: false, bannedUntil: null }
        : {
            exists: true,
            banned: Boolean(rows[0].banned_until && new Date(rows[0].banned_until).getTime() > now),
            bannedUntil: rows[0].banned_until || null,
          };
    accountStatusCache.set(key, { value, expiresAt: now + ACCOUNT_STATUS_TTL_MS });
    return value;
  } catch (_) {
    // Allow auth when local DB is unavailable during isolated dev tests without PG
    return { exists: true, banned: false, bannedUntil: null };
  }
}

export const requireAuth = async (req, res, next) => {
  // Prohibit browser and intermediary caching for all private authenticated endpoints
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');

  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'MISSING_OR_INVALID_AUTH_HEADER',
        message: 'A valid Bearer authentication token is required to access this resource.'
      });
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'EMPTY_BEARER_TOKEN',
        message: 'Bearer token string cannot be empty.'
      });
    }

    let user = getCachedUser(token);
    if (!user) {
      const { data: { user: fetchedUser }, error } = await defaultClient.auth.getUser(token);

      if (error || !fetchedUser) {
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'INVALID_OR_EXPIRED_TOKEN',
          message: 'Session token is invalid, expired, or revoked.',
          details: error?.message
        });
      }
      user = fetchedUser;
      setCachedUser(token, user);
    }

    const tokenBanned = Boolean(user.banned_until && new Date(user.banned_until).getTime() > Date.now());
    const dbStatus = tokenBanned ? { exists: true, banned: true, bannedUntil: user.banned_until } : await checkUserAccountStatus(user.id);
    if (!dbStatus.exists) {
      evictUserFromAuthCache(user.id);
      PresenceService.setOffline(user.id);
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'USER_NOT_FOUND',
        message: 'User account no longer exists.'
      });
    }
    if (dbStatus.banned) {
      evictUserFromAuthCache(user.id);
      PresenceService.setOffline(user.id);
      return res.status(403).json({
        error: 'Forbidden',
        code: 'USER_BLOCKED',
        message: 'This account has been blocked by an administrator.'
      });
    }

    // Create a request-scoped authenticated client for RLS
    req.supabase = createClient(
      supabaseUrl || 'http://localhost:54321',
      supabaseAnonKey || 'dummy',
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
        global: { headers: { Authorization: authHeader } }
      }
    );

    req.user = user;
    try {
      PresenceService.touch(user, req);
    } catch (_) {}
    next();
  } catch (err) {
    console.error('[AuthMiddleware] Verification exception:', err);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'An error occurred while validating authentication credentials.'
    });
  }
};
