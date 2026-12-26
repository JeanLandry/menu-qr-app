const crypto = require('crypto');
const {
  PUBLIC_ORIGIN,
  getSasPayConfig,
  getSupabaseConfig,
  safeCheckoutUrl,
  clampStr,
  normalizePhone,
  updateOrderPaymentInSupabase,
  shouldForwardLegacyRequest,
  forwardToPublicOrigin,
} = require('./_lib');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const sp = getSasPayConfig();
  if (!sp.configured) {
    if (shouldForwardLegacyRequest(req)) {
      try {
        return await forwardToPublicOrigin(req, res, '/api/saspay/create-checkout', req.body);
      } catch {
        return res.status(502).json({
          error: 'Connexion au service de paiement impossible pour le moment. Réessayez ou utilisez la commande WhatsApp.',
        });
      }
    }
    return res.status(503).json({
      error: 'Le paiement mobile est en cours d’activation. Utilisez la commande WhatsApp.',
      code: 'SASPAY_NOT_CONFIGURED',
    });
  }

  const sb = getSupabaseConfig();
  const dbKey = sb.serviceKey || sb.anonKey;
  if (!dbKey) {
    return res.status(503).json({
      error: 'Configuration serveur Supabase manquante (SUPABASE_ANON_KEY).',
      code: 'SUPABASE_NOT_CONFIGURED',
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ error: 'Requête JSON invalide.' });
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0 || items.length > 40) {
    return res.status(400).json({ error: 'Panier invalide (1 à 40 lignes).' });
  }

  const isTakeaway = body.orderMode === 'emporter';
  const tableNum = isTakeaway ? 1 : Math.max(1, Math.min(200, Math.round(Number(body.tableNum) || 1)));
  const clientName = clampStr(body.clientName, 60);
  const phone = normalizePhone(body.phone);
  const pickupTime = clampStr(body.pickupTime, 40);
  const noteRaw = clampStr(body.noteClient, 300);
  const emailRaw = clampStr(body.customerEmail, 120);
  const customerEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)
    ? emailRaw
    : 'client@petitdakar.app';

  if (clientName.length < 2) {
    return res.status(400).json({ error: 'Nom du client requis.' });
  }

  const noteSegments = [`Client : ${clientName}`];
  if (isTakeaway) {
    noteSegments.push('Mode : À emporter');
    if (phone) noteSegments.push(`Tél : ${phone}`);
    if (pickupTime) noteSegments.push(`Retrait : ${pickupTime}`);
  }
  noteSegments.push('Paiement : Mobile Money (SasPay)');
  if (noteRaw) noteSegments.push(noteRaw);
  const composedNote = noteSegments.join(' | ').slice(0, 500);

  // 1. Créer la commande via la RPC Supabase (montant strictement recalculé côté DB !)
  const cleanRpcItems = items.map((i) => ({
    plat_id: String(i.plat_id || i.id || ''),
    variant_id: i.variant_id ? String(i.variant_id) : null,
    side: i.side ? clampStr(i.side, 60) : null,
    quantite: Math.max(1, Math.min(50, Math.round(Number(i.quantite) || 1))),
  }));

  let order;
  try {
    const rpcHeaders = {
      apikey: dbKey,
      'Content-Type': 'application/json',
    };
    if (sb.serviceKey || dbKey.startsWith('eyJ')) {
      rpcHeaders.Authorization = `Bearer ${dbKey}`;
    }
    const baseRpcPayload = {
      p_restaurant_id: sb.restaurantId,
      p_table_num: tableNum,
      p_items: cleanRpcItems,
      p_note_client: composedNote,
    };
    let rpcRes = await fetch(`${sb.url}/rest/v1/rpc/creer_commande`, {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify(baseRpcPayload),
    });
    let errData = null;
    if (!rpcRes.ok) {
      errData = await rpcRes.json().catch(() => ({}));
      const msg = String((errData && errData.message) || '');
      if (errData && (errData.code === 'PGRST203' || /Could not choose the best candidate function/i.test(msg))) {
        rpcRes = await fetch(`${sb.url}/rest/v1/rpc/creer_commande`, {
          method: 'POST',
          headers: rpcHeaders,
          body: JSON.stringify({
            ...baseRpcPayload,
            p_mode_paiement: 'saspay',
            p_reference_paiement: null,
            p_transaction_ref: null,
          }),
        });
        if (!rpcRes.ok) {
          errData = await rpcRes.json().catch(() => ({}));
        }
      }
    }
    if (!rpcRes.ok) {
      return res.status(400).json({
        error: (errData && errData.message) || 'Impossible de créer la commande.',
      });
    }
    order = await rpcRes.json();
  } catch {
    return res.status(502).json({ error: 'Serveur de commandes indisponible.' });
  }

  const totalFcfa = Math.round(Number(order.total_fcfa) || 0);
  if (totalFcfa < 100) {
    return res.status(400).json({ error: 'Montant minimum insuffisant pour le paiement en ligne.' });
  }

  // 2. Créer la session de checkout hébergée SasPay (montant issu de PostgreSQL uniquement)
  const returnParams = new URLSearchParams();
  if (isTakeaway) {
    returnParams.set('mode', 'emporter');
  } else {
    returnParams.set('table', String(order.table_num || tableNum));
  }
  returnParams.set('paid_order', String(order.numero_commande || ''));
  if (order.id) {
    returnParams.set('oid', String(order.id));
  }

  const payload = {
    amount: totalFcfa.toFixed(2),
    currency: 'XOF',
    country: 'CI',
    description: isTakeaway
      ? `Commande À emporter #${order.numero_commande} — Petit Dakar - Vridi`
      : `Commande #${order.numero_commande} (Table ${order.table_num}) — Petit Dakar - Vridi`,
    customer_name: clientName,
    customer_email: customerEmail,
    ...(phone ? { customer_phone: phone } : {}),
    return_url: `${PUBLIC_ORIGIN}/?${returnParams.toString()}`,
    metadata: {
      order_id: String(order.id),
      numero_commande: Number(order.numero_commande) || 0,
      restaurant_id: sb.restaurantId,
      mode: isTakeaway ? 'emporter' : 'table',
      table_num: Number(order.table_num || tableNum),
    },
  };

  try {
    const spRes = await fetch(`${sp.apiBase}/checkout-sessions/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sp.secretKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify(payload),
    });

    const spJson = await spRes.json().catch(() => ({}));
    const sessionData = spJson.data || spJson;
    if (!spRes.ok || !sessionData.checkout_url || !sessionData.id) {
      const rawDetail =
        (spJson && spJson.error && (spJson.error.detail || spJson.error.message)) ||
        (spJson && (spJson.detail || spJson.message)) ||
        '';
      const safeDetail = clampStr(rawDetail, 180);
      return res.status(502).json({
        error: safeDetail
          ? `SasPay a refusé le paiement (${spRes.status}) : ${safeDetail}`
          : `Impossible d’ouvrir la page de paiement SasPay (${spRes.status}). Vous pouvez commander via WhatsApp.`,
        saspay_status: spRes.status,
      });
    }

    const checkoutUrl = safeCheckoutUrl(sessionData.checkout_url, sp.allowedCheckoutHost);
    if (!checkoutUrl) {
      return res.status(502).json({ error: 'URL de paiement invalide renvoyée par le prestataire.' });
    }

    // 3. Lier la session SasPay à la commande (si colonnes SQL ajoutées)
    await updateOrderPaymentInSupabase({
      orderId: order.id,
      patch: {
        paiement_statut: 'en_attente',
        paiement_mode: 'saspay',
        paiement_session_id: String(sessionData.id),
      },
    });

    return res.status(201).json({
      order: {
        id: order.id,
        numero_commande: order.numero_commande,
        table_num: order.table_num,
        total_fcfa: totalFcfa,
        items_json: order.items_json,
        note_client: order.note_client,
      },
      session_id: String(sessionData.id),
      checkout_url: checkoutUrl,
      sandbox: sp.isSandbox,
    });
  } catch {
    return res.status(502).json({
      error: 'Erreur de communication avec SasPay. Essayez via WhatsApp.',
    });
  }
};
