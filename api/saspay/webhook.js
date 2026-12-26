const crypto = require('crypto');
const {
  getSasPayConfig,
  updateOrderPaymentInSupabase,
} = require('./_lib');

const TOLERANCE_SECONDS = 300;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isValidSignature(rawBody, signatureHeader, timestampHeader, secret) {
  if (!secret || !signatureHeader || !timestampHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > TOLERANCE_SECONDS) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest('hex');

  const a = Buffer.from(String(signatureHeader).trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
    return res.status(204).end();
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.status(200).json({ ok: true, service: 'saspay-webhook' });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  let rawBody = '';
  try {
    rawBody = await readRawBody(req);
  } catch {
    return res.status(400).json({ error: 'Corps de requête illisible.' });
  }

  const sp = getSasPayConfig();
  if (!sp.webhookSecret) {
    // Aucun secret configuré : aucune écriture en base n'est possible.
    // On répond 503 uniquement aux vrais événements financiers (pour que SasPay
    // les retente après ajout du secret) et 200 OK aux pings de vérification.
    const headerEvent = String(req.headers['x-webhook-event'] || '').toLowerCase();
    let parsedProbe = null;
    try { parsedProbe = rawBody ? JSON.parse(rawBody) : null; } catch { /* ignore */ }
    const bodyEvent = String((parsedProbe && (parsedProbe.event || parsedProbe.type)) || '').toLowerCase();
    const evt = bodyEvent || headerEvent;
    const isRealEvent =
      evt.startsWith('transaction.') ||
      evt.startsWith('settlement.') ||
      evt.startsWith('wallet_transfer.');
    if (!isRealEvent) {
      return res.status(200).json({ ok: true, received: true, awaiting_secret: true });
    }
    return res.status(503).json({ error: 'Webhook secret non configuré.' });
  }

  const sig = req.headers['x-webhook-signature'];
  const ts = req.headers['x-webhook-timestamp'];
  if (!isValidSignature(rawBody, sig, ts, sp.webhookSecret)) {
    return res.status(403).json({ error: 'Signature webhook invalide ou expirée.' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: 'JSON invalide.' });
  }

  const event = String(payload.event || req.headers['x-webhook-event'] || '');
  const data = payload.data || {};
  const metadata = data.metadata || {};
  const orderId = metadata.order_id ? String(metadata.order_id) : null;
  const sessionId =
    data.checkout_session_id ||
    data.session_id ||
    (data.checkout_session && data.checkout_session.id) ||
    null;

  if (event === 'transaction.success') {
    await updateOrderPaymentInSupabase({
      orderId,
      sessionId,
      patch: {
        paiement_statut: 'paye',
        paiement_mode: data.network ? `saspay:${String(data.network).slice(0, 30)}` : 'saspay',
        paiement_ref: String(data.reference || data.id || ''),
        paiement_date: new Date().toISOString(),
      },
    });
  } else if (event === 'transaction.failed' || event === 'transaction.cancelled') {
    await updateOrderPaymentInSupabase({
      orderId,
      sessionId,
      patch: {
        paiement_statut: 'echoue',
      },
    });
  }

  return res.status(200).json({ received: true });
}

handler.config = {
  api: {
    bodyParser: false,
  },
};

module.exports = handler;
