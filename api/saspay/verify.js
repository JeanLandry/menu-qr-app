const {
  getSasPayConfig,
  updateOrderPaymentInSupabase,
  shouldForwardLegacyRequest,
  forwardToPublicOrigin,
} = require('./_lib');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const sessionId = String((req.query && req.query.session_id) || '').trim();
  if (!/^[a-zA-Z0-9\-_=]{6,120}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Identifiant de session invalide.' });
  }

  const sp = getSasPayConfig();
  if (!sp.configured) {
    if (shouldForwardLegacyRequest(req)) {
      try {
        return await forwardToPublicOrigin(
          req,
          res,
          `/api/saspay/verify?session_id=${encodeURIComponent(sessionId)}`
        );
      } catch {
        return res.status(502).json({ error: 'Vérification impossible pour le moment.' });
      }
    }
    return res.status(503).json({ error: 'SasPay non configuré.' });
  }

  try {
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
    const session = spJson.data || spJson;
    const status = String(session.status || 'PENDING').toUpperCase();
    const isPaid = status === 'PAID' || status === 'SUCCESS' || status === 'COMPLETED';
    const orderId = session.metadata && session.metadata.order_id ? String(session.metadata.order_id) : '';
    const orderNum = session.metadata && session.metadata.numero_commande ? Number(session.metadata.numero_commande) : null;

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
      session_id: sessionId,
      numero_commande: orderNum,
      amount: session.amount || null,
      currency: session.currency || 'XOF',
    });
  } catch {
    return res.status(502).json({ error: 'Erreur lors de la vérification du paiement.' });
  }
};
