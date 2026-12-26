/* Shared server-side helpers for SasPay integration (never exposed as a route) */
const DEFAULT_SUPABASE_URL = 'https://csnpydxzsceiwprnuphe.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_8enHEhXHu1tnfLm-YK6vlg_vCSRkCcl';
const DEFAULT_RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const PUBLIC_ORIGIN = 'https://www.petitdakar.app';

function getSasPayConfig() {
  const secretKey = String(process.env.SASPAY_SECRET_KEY || '').trim();
  const webhookSecret = String(process.env.SASPAY_WEBHOOK_SECRET || '').trim();
  const isSandbox = secretKey.startsWith('sk_test_');
  return {
    configured: Boolean(secretKey),
    secretKey,
    webhookSecret,
    isSandbox,
    apiBase: isSandbox
      ? 'https://sandbox-api.saspay.me/api/v1'
      : 'https://api.saspay.me/api/v1',
    allowedCheckoutHost: isSandbox
      ? 'sandbox-checkout.saspay.me'
      : 'pay.saspay.me',
  };
}

function getSupabaseConfig() {
  return {
    url: String(process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/+$/, ''),
    anonKey: String(process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim(),
    serviceKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    restaurantId: String(process.env.RESTAURANT_ID || DEFAULT_RESTAURANT_ID).trim(),
  };
}

function safeCheckoutUrl(rawUrl, expectedHost) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const host = parsed.hostname.toLowerCase();
    if (
      host === String(expectedHost || '').toLowerCase() ||
      host === 'saspay.me' ||
      host.endsWith('.saspay.me')
    ) {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

function clampStr(v, maxLen = 120) {
  return String(v || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('+')) return digits.slice(0, 16);
  if (digits.length === 10 && digits.startsWith('0')) return `+225${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return '';
}

async function updateOrderPaymentInSupabase({ orderId, sessionId, patch }) {
  const { url, serviceKey } = getSupabaseConfig();
  if (!serviceKey) return { updated: false, reason: 'no_service_key' };

  const headers = {
    apikey: serviceKey,
    'Content-Type': 'application/json',
    Prefer: 'return=minimal',
  };
  if (serviceKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }

  let query = '';
  if (orderId) {
    query = `id=eq.${encodeURIComponent(orderId)}`;
  } else if (sessionId) {
    query = `paiement_session_id=eq.${encodeURIComponent(sessionId)}`;
  } else {
    return { updated: false, reason: 'missing_key' };
  }

  // Ne jamais écraser un paiement déjà confirmé par un échec tardif
  if (patch.paiement_statut === 'echoue') {
    query += '&paiement_statut=neq.paye';
  }

  try {
    const res = await fetch(`${url}/rest/v1/commandes?${query}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      return { updated: false, reason: `http_${res.status}` };
    }
    return { updated: true };
  } catch {
    return { updated: false, reason: 'network_error' };
  }
}

const LEGACY_HOSTS = new Set(['menu-qr-app-jxw8.vercel.app']);

function shouldForwardLegacyRequest(req) {
  if (!req || !req.headers) return false;
  if (String(req.headers['x-pd-forwarded'] || '') === '1') return false;
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');
  return LEGACY_HOSTS.has(rawHost);
}

async function forwardToPublicOrigin(req, res, apiPath, body) {
  const target = new URL(apiPath, PUBLIC_ORIGIN);
  if (target.origin !== PUBLIC_ORIGIN) {
    return res.status(503).json({
      error: 'Le paiement mobile est en cours d’activation. Utilisez la commande WhatsApp.',
      code: 'SASPAY_NOT_CONFIGURED',
    });
  }
  const init = {
    method: req.method,
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      'x-pd-forwarded': '1',
    },
  };
  if (req.method === 'POST') {
    init.headers['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body ?? {});
  }
  const upRes = await fetch(target.href, init);
  const text = await upRes.text();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(upRes.status).send(text);
}

module.exports = {
  PUBLIC_ORIGIN,
  getSasPayConfig,
  getSupabaseConfig,
  safeCheckoutUrl,
  clampStr,
  normalizePhone,
  updateOrderPaymentInSupabase,
  shouldForwardLegacyRequest,
  forwardToPublicOrigin,
};
