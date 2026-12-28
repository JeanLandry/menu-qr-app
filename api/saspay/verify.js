const {
  getSasPayConfig,
  getSupabaseConfig,
  updateOrderPaymentInSupabase,
  shouldForwardLegacyRequest,
  forwardToPublicOrigin,
} = require('./_lib');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function findSessionIdByOrderId(sp, orderId) {
  // 1. Chercher en base Supabase si la clé service_role est disponible
  const sb = getSupabaseConfig();
  if (sb.serviceKey) {
    try {
      const headers = { apikey: sb.serviceKey };
      if (sb.serviceKey.startsWith('eyJ')) {
        headers.Authorization = `Bearer ${sb.serviceKey}`;
      }
      const dbRes = await fetch(
        `${sb.url}/rest/v1/commandes?id=eq.${encodeURIComponent(orderId)}&select=paiement_session_id,paiement_statut,numero_commande,total_fcfa&limit=1`,
        { headers }
      );
      if (dbRes.ok) {
        const rows = await dbRes.json().catch(() => []);
        if (Array.isArray(rows) && rows[0] && rows[0].paiement_session_id) {
          return {
            sessionId: String(rows[0].paiement_session_id),
            orderRow: rows[0],
          };
        }
        if (Array.isArray(rows) && rows[0]) {
          return { sessionId: '', orderRow: rows[0] };
        }
      }
    } catch { /* fallback to SasPay list */ }
  }

  // 2. Sinon, chercher dans les sessions SasPay récentes via metadata.order_id
  try {
    const listRes = await fetch(`${sp.apiBase}/checkout-sessions/?page=1&page_size=25`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${sp.secretKey}` },
    });
    if (listRes.ok) {
      const listJson = await listRes.json().catch(() => ({}));
      const results = Array.isArray(listJson.results)
        ? listJson.results
        : (Array.isArray(listJson.data) ? listJson.data : []);
      const match = results.find(
        (s) => s && s.metadata && String(s.metadata.order_id || '') === orderId
      );
      if (match && match.id) {
        return { sessionId: String(match.id), sessionObj: match, orderRow: null };
      }
    }
  } catch { /* ignore */ }

  return { sessionId: '', orderRow: null };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  let sessionId = String((req.query && req.query.session_id) || '').trim();
  const orderIdParam = String((req.query && (req.query.order_id || req.query.oid)) || '').trim();

  const hasValidSession = /^[a-zA-Z0-9\-_=]{6,120}$/.test(sessionId);
  const hasValidOrderId = UUID_RE.test(orderIdParam);

  if (!hasValidSession && !hasValidOrderId) {
    return res.status(400).json({ error: 'Identifiant de session invalide.' });
  }

  const sp = getSasPayConfig();
  if (!sp.configured) {
    if (shouldForwardLegacyRequest(req)) {
      try {
        const qs = hasValidSession
          ? `session_id=${encodeURIComponent(sessionId)}`
          : `order_id=${encodeURIComponent(orderIdParam)}`;
        return await forwardToPublicOrigin(req, res, `/api/saspay/verify?${qs}`);
      } catch {
        return res.status(502).json({ error: 'Vérification impossible pour le moment.' });
      }
    }
    return res.status(503).json({ error: 'SasPay non configuré.' });
  }

  try {
    let session = null;
    let fallbackOrderRow = null;

    if (!hasValidSession && hasValidOrderId) {
      const found = await findSessionIdByOrderId(sp, orderIdParam);
      fallbackOrderRow = found.orderRow || null;
      if (found.sessionObj) {
        session = found.sessionObj;
        sessionId = String(found.sessionObj.id);
      } else if (found.sessionId) {
        sessionId = found.sessionId;
      } else if (fallbackOrderRow && fallbackOrderRow.paiement_statut === 'paye') {
        return res.status(200).json({
          paid: true,
          status: 'PAID',
          order_id: orderIdParam,
          session_id: '',
          numero_commande: Number(fallbackOrderRow.numero_commande) || null,
          amount: fallbackOrderRow.total_fcfa || null,
          currency: 'XOF',
        });
      } else {
        return res.status(404).json({ error: 'Session de paiement introuvable pour cette commande.' });
      }
    }

    if (!session) {
      const spRes = await fetch(
        `${sp.apiBase}/checkout-sessions/${encodeURIComponent(sessionId)}/`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${sp.secretKey}`,
          },
        }
      );

      if (!spRes.ok) {
        return res.status(502).json({ error: 'Vérification impossible pour le moment.' });
      }

      const spJson = await spRes.json().catch(() => ({}));
      session = spJson.data || spJson;
    }

    const status = String(session.status || 'PENDING').toUpperCase();
    const isPaid = status === 'PAID' || status === 'SUCCESS' || status === 'COMPLETED';
    const orderId = (session.metadata && session.metadata.order_id ? String(session.metadata.order_id) : '') || (hasValidOrderId ? orderIdParam : '');
    const orderNum =
      (session.metadata && session.metadata.numero_commande ? Number(session.metadata.numero_commande) : null) ||
      (fallbackOrderRow ? Number(fallbackOrderRow.numero_commande) || null : null);

    if (isPaid) {
      await updateOrderPaymentInSupabase({
        orderId: orderId || null,
        sessionId,
        patch: {
          paiement_statut: 'paye',
          paiement_mode: 'saspay',
          paiement_ref: String(session.transaction || session.id || sessionId),
          paiement_date: new Date().toISOString(),
        },
      });
    } else if (status === 'EXPIRED' || status === 'CANCELLED' || status === 'FAILED') {
      await updateOrderPaymentInSupabase({
        orderId: orderId || null,
        sessionId,
        patch: {
          paiement_statut: 'echoue',
        },
      });
    }

    return res.status(200).json({
      paid: isPaid,
      status,
      order_id: orderId || null,
      session_id: sessionId,
      numero_commande: orderNum,
      amount: session.amount || (fallbackOrderRow ? fallbackOrderRow.total_fcfa : null),
      currency: session.currency || 'XOF',
    });
  } catch {
    return res.status(502).json({ error: 'Erreur lors de la vérification du paiement.' });
  }
};
