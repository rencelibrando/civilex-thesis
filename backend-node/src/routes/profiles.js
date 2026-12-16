import express from 'express';
import multer from 'multer';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth.js';
import {
  detectImageContentType,
  isSafeExternalRedirectUrl,
  pickAvatarCandidates,
  resolveAvatarExtension,
  rewriteToPublicUrl as rewriteUrlToPublic,
} from '../utils/avatarHelpers.js';

dotenv.config({ quiet: true });

const router = express.Router();

// High-speed In-Memory Avatar Cache for Client Latency Optimization
// Prevents redundant round-trips to Supabase storage on every page navigation
const avatarMemoryCache = new Map(); // userId -> { buffer, contentType, etag, expiresAt }
const AVATAR_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes TTL
const MAX_AVATAR_CACHE_ENTRIES = 200;

function getCachedAvatar(userId) {
  const item = avatarMemoryCache.get(userId);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    avatarMemoryCache.delete(userId);
    return null;
  }
  return item;
}

function setCachedAvatar(userId, buffer, contentType, etag) {
  if (avatarMemoryCache.size >= MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = avatarMemoryCache.keys().next().value;
    if (oldestKey) avatarMemoryCache.delete(oldestKey);
  }
  avatarMemoryCache.set(userId, {
    buffer,
    contentType,
    etag,
    expiresAt: Date.now() + AVATAR_CACHE_TTL_MS,
  });
}

function invalidateCachedAvatar(userId) {
  if (userId) avatarMemoryCache.delete(userId);
}

// In-memory profile data cache (30s TTL per user)
const profileMemoryCache = new Map();
const PROFILE_CACHE_TTL_MS = 30 * 1000;

function getCachedProfile(userId) {
  const item = profileMemoryCache.get(userId);
  if (!item) return null;
  if (Date.now() - item.timestamp > PROFILE_CACHE_TTL_MS) {
    profileMemoryCache.delete(userId);
    return null;
  }
  return item.data;
}

function setCachedProfile(userId, data) {
  if (profileMemoryCache.size > 200) {
    const oldestKey = profileMemoryCache.keys().next().value;
    if (oldestKey) profileMemoryCache.delete(oldestKey);
  }
  profileMemoryCache.set(userId, { timestamp: Date.now(), data });
}

function invalidateCachedProfile(userId) {
  if (userId) profileMemoryCache.delete(userId);
}

// Memory storage for avatar images (max 5MB, images only)
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPEG, PNG, WEBP, GIF) are allowed'), false);
    }
  }
});

// Service-role client for admin operations (e.g. ensuring profile exists)
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL || 'http://localhost:54321',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy',
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

/**
 * Returns the public-facing Supabase base URL for generating externally
 * accessible asset links. Prefers SUPABASE_PUBLIC_URL (tunnel/production URL)
 * over SUPABASE_URL (which may be localhost in local-hosted setups).
 */
function getPublicSupabaseUrl() {
  return (
    process.env.SUPABASE_PUBLIC_URL ||
    process.env.SUPABASE_URL ||
    'http://localhost:54321'
  );
}

/**
 * Rewrites any localhost:54321 / 127.0.0.1:54321 references in a URL
 * to the public Supabase URL (tunnel). Returns the URL unchanged if
 * the public URL is also localhost.
 */
function rewriteToPublicUrl(url) {
  return rewriteUrlToPublic(url, getPublicSupabaseUrl(), process.env.SUPABASE_URL || '');
}

// Ensure 'avatars' storage bucket exists and is public
async function ensureAvatarsBucket() {
  try {
    const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
    if (error) {
      console.warn('[Storage] listBuckets error:', error.message);
      return;
    }
    const bucket = buckets?.find((b) => b.name === 'avatars');
    if (!bucket) {
      await supabaseAdmin.storage.createBucket('avatars', {
        public: true,
        fileSizeLimit: 5 * 1024 * 1024,
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      });
      console.log("[Storage] Created 'avatars' bucket with public access.");
    } else if (!bucket.public) {
      await supabaseAdmin.storage.updateBucket('avatars', { public: true });
      console.log("[Storage] Updated 'avatars' bucket to public access.");
    }
  } catch (e) {
    console.warn('[Storage] ensureAvatarsBucket note:', e.message);
  }
}
// Auto-verify bucket
ensureAvatarsBucket();

// Public route to retrieve avatar bytes directly (bypasses browser CORS & storage RLS in production)
router.get('/avatar/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId || typeof userId !== 'string' || userId.includes('..') || userId.includes('/')) {
      return res.status(400).send('Invalid user ID');
    }

    const internalSupabaseUrl = process.env.SUPABASE_URL || '';
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    // Step 1: Check high-speed in-memory avatar cache (<1ms response time)
    const cached = getCachedAvatar(userId);
    if (cached) {
      if (req.headers['if-none-match'] === cached.etag) {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return res.status(304).end();
      }
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('ETag', cached.etag);
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      return res.send(cached.buffer);
    }

    // Fetch profile row early so we know which filename extension is active
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('avatar_url')
      .eq('id', userId)
      .maybeSingle();

    // Step 2: Try finding the file in Supabase storage via service-role (newest first)
    const { data: files } = await supabaseAdmin.storage
      .from('avatars')
      .list(userId, { limit: 20, sortBy: { column: 'updated_at', order: 'desc' } });

    const candidates = pickAvatarCandidates(files, profile?.avatar_url);
    for (const avatarFile of candidates) {
      const filePath = `${userId}/${avatarFile.name}`;
      const { data: blob, error: downloadError } = await supabaseAdmin.storage
        .from('avatars')
        .download(filePath);

      if (!downloadError && blob) {
        const buffer = Buffer.from(await blob.arrayBuffer());
        const contentType = detectImageContentType(buffer, avatarFile.name, blob.type);
        const etag = `"${crypto.createHash('md5').update(buffer).digest('hex')}"`;

        setCachedAvatar(userId, buffer, contentType, etag);

        if (req.headers['if-none-match'] === etag) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          return res.status(304).end();
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return res.send(buffer);
      }
    }

    // Check profiles table for external OAuth avatar URL (never redirect to internal Docker URLs)
    if (isSafeExternalRedirectUrl(profile?.avatar_url, internalSupabaseUrl)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(302, profile.avatar_url);
    }

    // Check auth user metadata for external OAuth avatar URL
    try {
      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
      const metaUrl = authUser?.user?.user_metadata?.avatar_url || authUser?.user?.user_metadata?.picture;
      if (isSafeExternalRedirectUrl(metaUrl, internalSupabaseUrl)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.redirect(302, metaUrl);
      }
    } catch (_) { }

    return res.status(404).send('Avatar not found');
  } catch (err) {
    console.error('Error streaming avatar:', err);
    return res.status(500).send('Error streaming avatar');
  }
});

// Get current user's profile
router.get('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const cached = getCachedProfile(userId);
    if (cached) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
      return res.json(cached);
    }

    let { data, error } = await req.supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (error && error.code !== 'PGRST116') throw error;

    const metaAvatar =
      req.user.user_metadata?.avatar_url ||
      req.user.user_metadata?.picture ||
      null;

    // If profile doesn't exist yet, auto-create and persist it for this authenticated user
    if (!data) {
      const initialProfile = {
        id: userId,
        full_name: req.user.user_metadata?.full_name || '',
        avatar_url: metaAvatar,
        notification_preferences: { email: true, push: false },
        theme_preferences: 'system',
      };

      try {
        const { data: created, error: createError } = await supabaseAdmin
          .from('profiles')
          .upsert(initialProfile, { onConflict: 'id' })
          .select()
          .maybeSingle();

        if (!createError && created) {
          data = created;
        } else {
          data = { ...initialProfile, created_at: new Date().toISOString() };
        }
      } catch (upsertErr) {
        data = { ...initialProfile, created_at: new Date().toISOString() };
      }
    }

    // Attach verified email from authenticated user token
    if (data) {
      data.email = req.user.email || '';
    }

    // If profile exists but avatar_url is empty/null, fall back to auth metadata
    if (data && !data.avatar_url && metaAvatar) {
      data.avatar_url = metaAvatar;
    }

    // Rewrite local or internal Docker Supabase origins to SUPABASE_PUBLIC_URL (tunnel)
    if (data?.avatar_url) {
      data.avatar_url = rewriteToPublicUrl(data.avatar_url);
    }

    // Store in fast memory cache for subsequent instant page navigation
    setCachedProfile(userId, data);

    // Strictly prohibit caching of user-private profile responses
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    res.json(data);
  } catch (err) {
    console.error("Error fetching profile:", err);
    res.status(500).json({ error: err.message });
  }
});

// Upload avatar for current user via service-role (guaranteed reliability)
router.post('/me/avatar', requireAuth, avatarUpload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file uploaded' });
    }

    await ensureAvatarsBucket();

    const userId = req.user.id;
    const ext = resolveAvatarExtension(req.file.originalname, req.file.mimetype);
    const fileName = `avatar.${ext}`;
    const filePath = `${userId}/${fileName}`;

    // Invalidate any existing cached avatar in memory
    invalidateCachedAvatar(userId);

    // Upload with supabaseAdmin (service role, always works)
    const { error: uploadError } = await supabaseAdmin.storage
      .from('avatars')
      .upload(filePath, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true
      });

    if (uploadError) {
      console.error('Avatar storage upload error in backend:', uploadError);
      return res.status(500).json({ error: uploadError.message });
    }

    // Remove stale avatar files with older extensions so Storage only keeps the active avatar
    try {
      const { data: existingFiles } = await supabaseAdmin.storage
        .from('avatars')
        .list(userId, { limit: 20 });
      const stalePaths = (existingFiles || [])
        .filter((f) => f.name && f.name !== fileName && f.name !== '.emptyFolderPlaceholder')
        .map((f) => `${userId}/${f.name}`);
      if (stalePaths.length > 0) {
        await supabaseAdmin.storage.from('avatars').remove(stalePaths);
      }
    } catch (cleanupErr) {
      console.warn('Could not clean up stale avatar extensions:', cleanupErr.message);
    }

    const { data: urlData } = supabaseAdmin.storage
      .from('avatars')
      .getPublicUrl(filePath);

    const newAvatarUrl = rewriteToPublicUrl(`${urlData.publicUrl}?t=${Date.now()}`);

    // Upsert into profiles table
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .upsert({ id: userId, avatar_url: newAvatarUrl }, { onConflict: 'id' })
      .select()
      .maybeSingle();

    if (profileError) {
      console.error('Failed to update profile record:', profileError);
    }

    // Keep Supabase auth user metadata in sync
    try {
      await supabaseAdmin.auth.admin.updateUserById(userId, {
        user_metadata: {
          ...req.user.user_metadata,
          avatar_url: newAvatarUrl
        }
      });
    } catch (metaErr) {
      console.warn('Could not sync user auth metadata:', metaErr);
    }

    invalidateCachedProfile(userId);
    return res.json({
      success: true,
      avatar_url: newAvatarUrl,
      profile: profile || { id: userId, avatar_url: newAvatarUrl }
    });
  } catch (err) {
    console.error('Error handling avatar upload:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Update (or create) user settings — upsert to handle missing profile rows
router.patch('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const {
      full_name,
      avatar_url,
      notification_preferences,
      theme_preferences,
      preferred_llm_connection_id
    } = req.body;

    // Invalidate avatar and profile cache
    invalidateCachedProfile(userId);
    if (avatar_url !== undefined) {
      invalidateCachedAvatar(userId);
    }

    const updates = { id: userId };
    if (full_name !== undefined) updates.full_name = full_name;
    if (avatar_url !== undefined) updates.avatar_url = avatar_url;
    if (notification_preferences !== undefined) updates.notification_preferences = notification_preferences;
    if (theme_preferences !== undefined) updates.theme_preferences = theme_preferences;
    if (preferred_llm_connection_id !== undefined) {
      updates.preferred_llm_connection_id = preferred_llm_connection_id || null;
    }

    // Use upsert so it creates the row if missing
    let { data, error } = await req.supabase
      .from('profiles')
      .upsert(updates, { onConflict: 'id' })
      .select()
      .maybeSingle();

    if (error) {
      console.warn("req.supabase upsert profile failed, falling back to supabaseAdmin:", error.message);
      const adminResult = await supabaseAdmin
        .from('profiles')
        .upsert(updates, { onConflict: 'id' })
        .select()
        .maybeSingle();
      data = adminResult.data;
      error = adminResult.error;
    }

    if (error) throw error;

    // Sync auth user metadata if fields like full_name or avatar_url changed
    try {
      const metaUpdates = {};
      if (full_name !== undefined) metaUpdates.full_name = full_name;
      if (avatar_url !== undefined) metaUpdates.avatar_url = avatar_url;

      if (Object.keys(metaUpdates).length > 0) {
        await supabaseAdmin.auth.admin.updateUserById(userId, {
          user_metadata: {
            ...req.user.user_metadata,
            ...metaUpdates
          }
        });
      }
    } catch (metaErr) {
      console.warn('Could not sync user auth metadata:', metaErr);
    }

    res.json(data);
  } catch (err) {
    console.error("Error updating profile:", err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/profiles/me
 * Permanently deletes the authenticated user's account, storage files, profile, and auth record.
 */
router.delete('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;

    // 1. Invalidate memory cache for avatar and profile
    invalidateCachedAvatar(userId);
    invalidateCachedProfile(userId);

    // 2. Remove avatar storage files if any
    try {
      const { data: files } = await supabaseAdmin.storage.from('avatars').list('', {
        search: userId
      });
      if (files && files.length > 0) {
        const filePaths = files.map(f => f.name);
        await supabaseAdmin.storage.from('avatars').remove(filePaths);
      }
    } catch (storageErr) {
      console.warn("Storage cleanup warning during account deletion:", storageErr.message);
    }

    // 3. Clean up user's chat sessions and documents
    try {
      await supabaseAdmin.from('chat_sessions').delete().eq('user_id', userId);
    } catch (sessionErr) {
      console.warn("Chat sessions deletion warning:", sessionErr.message);
    }
    try {
      await supabaseAdmin.from('documents').delete().eq('user_id', userId);
    } catch (docErr) {
      console.warn("Documents deletion warning:", docErr.message);
    }

    // 4. Remove row from profiles table
    try {
      await supabaseAdmin.from('profiles').delete().eq('id', userId);
    } catch (dbErr) {
      console.warn("Profile table deletion warning:", dbErr.message);
    }

    // 5. Permanently delete user from Supabase auth.users using supabaseAdmin
    const { error: authDeleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (authDeleteError) {
      console.error("Auth admin deleteUser error:", authDeleteError);
      return res.status(500).json({ error: authDeleteError.message || "Failed to delete auth user." });
    }

    res.json({ success: true, message: "Account successfully deleted." });
  } catch (err) {
    console.error("Error deleting user account:", err);
    res.status(500).json({ error: err.message || "An unexpected error occurred while deleting account." });
  }
});

export default router;
