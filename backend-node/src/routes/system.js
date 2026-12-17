import crypto from 'crypto';
import express from 'express';
import { execSync } from 'child_process';
import os from 'os';
import { createClient } from '@supabase/supabase-js';
import { evictUserFromAuthCache, requireAuth } from '../middleware/auth.js';
import { PresenceService } from '../services/presence.js';
import {
  isVectraForgeEnabled,
  vfGetJobsSummary,
  vfListLlmConnections,
} from '../services/vectraforgeClient.js';

const supabaseUrl = process.env.SUPABASE_URL || 'http://localhost:54321';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || 'dummy';
const authClient = createClient(supabaseUrl, supabaseAnonKey);

const extractAuthUser = async (req) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.substring(7).trim();
    if (!token) return null;
    const { data: { user }, error } = await authClient.auth.getUser(token);
    if (error || !user) return null;
    return user;
  } catch (_) {
    return null;
  }
};

const router = express.Router();

export function detectHostSystemTheme() {
  const platform = os.platform();

  if (platform === 'linux') {
    // 1. GNOME desktop color-scheme
    try {
      const out = execSync("gsettings get org.gnome.desktop.interface color-scheme 2>/dev/null", {
        timeout: 400,
      })
        .toString()
        .trim();
      if (out.includes('dark')) return 'dark';
      if (out.includes('light')) return 'light';
    } catch (_) {}

    // 2. FreeDesktop portal appearance via dbus
    try {
      const portal = execSync(
        "dbus-send --session --print-reply=literal --dest=org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop org.freedesktop.portal.Settings.Read string:org.freedesktop.appearance string:color-scheme 2>/dev/null",
        { timeout: 400 }
      )
        .toString()
        .trim();
      if (portal.includes('uint32 1')) return 'dark';
      if (portal.includes('uint32 2')) return 'light';
    } catch (_) {}

    // 3. GTK theme name
    try {
      const gtk = execSync("gsettings get org.gnome.desktop.interface gtk-theme 2>/dev/null", {
        timeout: 400,
      })
        .toString()
        .trim();
      if (gtk.toLowerCase().includes('dark')) return 'dark';
      if (gtk.toLowerCase().includes('light')) return 'light';
    } catch (_) {}

    // 4. KDE Plasma
    try {
      const kde = execSync(
        "kreadconfig5 --group General --key ColorScheme 2>/dev/null || kreadconfig6 --group General --key ColorScheme 2>/dev/null",
        { timeout: 400 }
      )
        .toString()
        .trim();
      if (kde.toLowerCase().includes('dark')) return 'dark';
    } catch (_) {}
  } else if (platform === 'darwin') {
    try {
      const style = execSync("defaults read -g AppleInterfaceStyle 2>/dev/null", { timeout: 400 })
        .toString()
        .trim();
      if (style.toLowerCase().includes('dark')) return 'dark';
    } catch (_) {}
  } else if (platform === 'win32') {
    try {
      const win = execSync(
        'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize" /v AppsUseLightTheme 2>nul',
        { timeout: 400 }
      ).toString();
      if (win.includes('0x0')) return 'dark';
      if (win.includes('0x1')) return 'light';
    } catch (_) {}
  }

  return 'dark';
}

router.get('/theme', (req, res) => {
  const systemTheme = detectHostSystemTheme();
  res.json({ systemTheme });
});

router.get('/models', requireAuth, async (req, res) => {
  if (!isVectraForgeEnabled()) {
    return res.json({ models: [] });
  }
  try {
    const models = await vfListLlmConnections();
    return res.json({ models });
  } catch (err) {
    console.error('[System Models Error]:', err.message);
    return res.status(503).json({ error: 'Could not retrieve available AI models.', models: [] });
  }
});

router.get('/queue', async (req, res) => {
  if (isVectraForgeEnabled()) {
    try {
      const summary = await vfGetJobsSummary();
      return res.json({
        max_concurrent: parseInt(process.env.MAX_CONCURRENT_QUERIES || '1', 10),
        active_queries: Number(summary.running_count || 0),
        queued_queries: Number(summary.queued_count || 0),
        offline: false,
        source: 'vectraforge',
      });
    } catch (err) {
      console.error('[VectraForge Queue Status Error]:', err.message);
      return res.status(503).json({
        error: 'The VectraForge AI engine is currently unreachable.',
        max_concurrent: parseInt(process.env.MAX_CONCURRENT_QUERIES || '1', 10),
        active_queries: 0,
        queued_queries: 0,
        offline: true,
      });
    }
  }
  const ragUrl = process.env.RAG_SERVICE_URL || 'http://localhost:8000';
  try {
    const response = await fetch(`${ragUrl}/system/queue-status`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      return res.status(502).json({ error: 'The AI service returned an unexpected response. Please try again shortly.' });
    }
    const data = await response.json();
    return res.json(data);
  } catch (err) {
    console.error('[Queue Status Error]:', err.message);
    return res.status(503).json({
      error: 'The AI legal engine is currently offline or unreachable.',
      max_concurrent: parseInt(process.env.MAX_CONCURRENT_QUERIES || '1', 10),
      active_queries: 0,
      queued_queries: 0,
      offline: true,
    });
  }
});

router.get('/online-users', async (req, res) => {
  try {
    const data = await PresenceService.getOnlineUsers();
    res.json(data);
  } catch (err) {
    console.error('[Online Users Error]:', err.message);
    res.status(500).json({ error: 'Failed to retrieve active users.', onlineCount: 0, users: [] });
  }
});

router.post('/heartbeat', async (req, res) => {
  try {
    const user = await extractAuthUser(req);
    if (user) {
      PresenceService.touch(user, req, req.body?.status || 'Active');
    }
    const data = await PresenceService.getOnlineUsers();
    res.json({ status: 'ok', onlineCount: data.onlineCount });
  } catch (err) {
    console.error('[Heartbeat Error]:', err.message);
    res.status(500).json({ error: 'Failed to process heartbeat.' });
  }
});

router.post('/offline', async (req, res) => {
  try {
    const user = await extractAuthUser(req);
    if (user) {
      PresenceService.setOffline(user.id);
    } else if (req.body?.userId) {
      PresenceService.setOffline(req.body.userId);
    }
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('[Offline Error]:', err.message);
    res.status(500).json({ error: 'Failed to update presence status.' });
  }
});

router.get('/status', async (req, res) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const loadAvg = os.loadavg();
  const cpus = os.cpus();

  const ragUrl = process.env.RAG_SERVICE_URL || 'http://localhost:8000';
  let ragQueue = null;
  try {
    const qResp = await fetch(`${ragUrl}/system/queue-status`, {
      signal: AbortSignal.timeout(3000),
    });
    if (qResp.ok) {
      ragQueue = await qResp.json();
    }
  } catch (_) {}

  let onlineUsers = { onlineCount: 0, users: [] };
  try {
    onlineUsers = await PresenceService.getOnlineUsers();
  } catch (_) {}

  res.json({
    timestamp: new Date().toISOString(),
    uptime: os.uptime(),
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: cpus[0]?.model || 'Unknown',
      cpuCores: cpus.length,
      loadAverage: loadAvg,
      memory: {
        totalBytes: totalMem,
        usedBytes: usedMem,
        freeBytes: freeMem,
        usedPercent: ((usedMem / totalMem) * 100).toFixed(1),
      },
    },
    concurrencyConfig: {
      maxConcurrentQueries: parseInt(process.env.MAX_CONCURRENT_QUERIES || '1', 10),
      maxQueueSize: parseInt(process.env.MAX_QUEUE_SIZE || '50', 10),
      queueTimeoutSeconds: parseInt(process.env.QUEUE_TIMEOUT_SECONDS || '180', 10),
    },
    queue: ragQueue,
    onlineUsers,
  });
});

function requireCivilexControlKey(req, res, next) {
  const configured = String(process.env.CIVILEX_INTERNAL_CONTROL_KEY || '').trim();
  if (!configured) {
    return res.status(503).json({
      error: 'CIVIL-LEX internal control key is not configured.',
      code: 'CONTROL_KEY_UNCONFIGURED',
    });
  }
  const incoming = String(req.headers['x-civilex-control-key'] || '').trim();
  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({
      error: 'Valid internal control key required.',
      code: 'FORBIDDEN',
    });
  }
  return next();
}

router.get('/internal/presence', requireCivilexControlKey, async (_req, res) => {
  try {
    const data = await PresenceService.getOnlineUsers();
    return res.json(data);
  } catch (err) {
    console.error('[Internal Presence Error]:', err.message);
    return res.status(500).json({ error: 'Failed to load presence.', onlineCount: 0, users: [] });
  }
});

router.post('/internal/users/:userId/revoke', requireCivilexControlKey, (req, res) => {
  const userId = String(req.params.userId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return res.status(400).json({ error: 'Invalid userId UUID.', code: 'INVALID_UUID' });
  }
  const evictedTokens = evictUserFromAuthCache(userId);
  PresenceService.setOffline(userId);
  return res.json({ ok: true, user_id: userId, evicted_tokens: evictedTokens });
});

export default router;
