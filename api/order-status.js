const {
  getSupabaseConfig,
  shouldForwardLegacyRequest,
  forwardToPublicOrigin,
} = require('./saspay/_lib');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Méthode non autorisée.' });
  }

  const orderId = String((req.query && (req.query.id || req.query.order_id)) || '').trim();
  if (!UUID_RE.test(orderId)) {
    return res.status(400).json({ error: 'Identifiant de commande invalide.' });
  }

  const sb = getSupabaseConfig();
  if (!sb.serviceKey) {
    if (shouldForwardLegacyRequest(req)) {
      try {
        return await forwardToPublicOrigin(
          req,
          res,
          `/api/order-status?id=${encodeURIComponent(orderId)}`
        );
      } catch {
        return res.status(502).json({ error: 'Vérification impossible pour le moment.' });
      }
    }
    return res.status(503).json({
      error: 'Suivi temps réel indisponible (configuration serveur manquante).',
      code: 'SUPABASE_SERVICE_KEY_MISSING',
    });
  }

  try {
    const headers = { apikey: sb.serviceKey };
    if (sb.serviceKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${sb.serviceKey}`;
    }
    const dbRes = await fetch(
      `${sb.url}/rest/v1/commandes?id=eq.${encodeURIComponent(orderId)}&select=id,numero_commande,table_num,statut,updated_at&limit=1`,
      { headers }
    );
    if (!dbRes.ok) {
      return res.status(502).json({ error: 'Impossible de consulter le statut de la commande.' });
    }
    const rows = await dbRes.json().catch(() => []);
    if (!Array.isArray(rows) || !rows[0]) {
      return res.status(404).json({ error: 'Commande introuvable.' });
    }
    const row = rows[0];
    const statut = String(row.statut || 'en_attente');
    return res.status(200).json({
      id: String(row.id),
      numero_commande: Number(row.numero_commande) || null,
      table_num: Number(row.table_num) || null,
      statut,
      ready: statut === 'prete' || statut === 'pret',
      updated_at: row.updated_at || null,
    });
  } catch {
    return res.status(502).json({ error: 'Erreur réseau lors de la vérification.' });
  }
};
