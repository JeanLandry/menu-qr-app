/* ============================================================================
   Couche de données hybride Supabase + secours local (Petit Dakar - Vridi)
   - Charge automatiquement le menu en direct depuis Supabase (restaurants,
     categories, plats) quand les tables sont créées.
   - Enregistre les commandes via la RPC sécurisée `creer_commande`.
   - Gère Supabase Auth (email + mot de passe), CRUD plats/prix et upload
     photos vers le bucket Storage `restaurant-assets`.
   - Fallback local transparent si le réseau ou le schéma SQL n'est pas encore
     prêt : les clients peuvent TOUJOURS commander sur WhatsApp.
   ============================================================================ */

window.AppStore = (() => {
  const KEYS = {
    restaurant: 'mqr_pdv_restaurant_v2',
    availability: 'mqr_pdv_plats_availability_v2',
    orders: 'mqr_pdv_commandes_v2',
    reservations: 'mqr_pdv_reservations_v1',
    session: 'mqr_pdv_sb_session_v1',
  };

  const CHANNEL_NAME = 'mqr_pdv_live_sync_v2';
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL_NAME) : null;

  let remoteReady = false;
  let remoteCategories = null;
  let remotePlats = null;
  let remoteRestaurant = null;

  function sbCfg() {
    const cfg = window.APP_CONFIG || {};
    const enabled = Boolean(cfg.useSupabase && cfg.supabaseUrl && cfg.supabaseAnonKey);
    return {
      enabled,
      url: String(cfg.supabaseUrl || '').replace(/\/+$/, ''),
      key: String(cfg.supabaseAnonKey || ''),
      restaurantId: cfg.restaurantId,
    };
  }

  function safeRead(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn('Stockage local indisponible :', err);
    }
    if (channel) {
      channel.postMessage({ key, at: Date.now() });
    }
  }

  function formatFCFA(amount) {
    const n = Math.round(Number(amount) || 0);
    const formatted = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return `${formatted} FCFA`;
  }

  function slugify(value) {
    return (value || 'plat')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `item-${Date.now()}`;
  }

  function clampText(value, maxLen = 200) {
    return String(value || '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim()
      .slice(0, maxLen);
  }

  function safeUrl(rawUrl, fallback = '/assets/images/tchep.jpg') {
    const raw = String(rawUrl || '').trim();
    if (!raw) return fallback;
    if (/[\u0000-\u001F\u007F\\]/.test(raw)) return fallback;
    if (raw.startsWith('/') && !raw.startsWith('//')) {
      return raw;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
      return fallback;
    } catch {
      return fallback;
    }
  }

  function sanitizeHttpBaseUrl(rawUrl, fallback = '') {
    const raw = String(rawUrl || '').trim();
    if (!raw) return fallback;
    if (/[\u0000-\u001F\u007F\\]/.test(raw)) return fallback;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fallback;
      if (parsed.username || parsed.password) return fallback;
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      return `${parsed.origin}${cleanPath}`;
    } catch {
      return fallback;
    }
  }

  function csvSafe(value) {
    const str = String(value ?? '');
    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${neutralized.replace(/"/g, '""')}"`;
  }

  function applyTheme(restaurant) {
    if (restaurant && restaurant.couleur && /^#[0-9A-Fa-f]{6}$/.test(restaurant.couleur)) {
      document.documentElement.style.setProperty('--accent', restaurant.couleur);
      document.documentElement.style.setProperty('--accent-hover', shadeHex(restaurant.couleur, -14));
      document.documentElement.style.setProperty('--accent-soft', hexWithAlpha(restaurant.couleur, 0.12));
    }
  }

  function shadeHex(hex, percent) {
    const num = parseInt(hex.slice(1), 16);
    const r = Math.min(255, Math.max(0, (num >> 16) + Math.round(2.55 * percent)));
    const g = Math.min(255, Math.max(0, ((num >> 8) & 0x00ff) + Math.round(2.55 * percent)));
    const b = Math.min(255, Math.max(0, (num & 0x0000ff) + Math.round(2.55 * percent)));
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  }

  function hexWithAlpha(hex, alpha) {
    const num = parseInt(hex.slice(1), 16);
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
  }

  /* ---- Session Supabase Auth ---- */
  function getSession() {
    const s = safeRead(KEYS.session, null);
    if (!s || !s.access_token) return null;
    return s;
  }

  function saveSession(session) {
    if (!session) {
      try { localStorage.removeItem(KEYS.session); } catch { /* ignore */ }
      return;
    }
    const expiresAt = session.expires_at || (Math.floor(Date.now() / 1000) + (session.expires_in || 3600));
    safeWrite(KEYS.session, { ...session, expires_at: expiresAt });
  }

  async function ensureFreshSession() {
    const s = getSession();
    if (!s) return null;
    const now = Math.floor(Date.now() / 1000);
    if (s.expires_at && s.expires_at - 60 > now) return s;
    if (!s.refresh_token) return null;

    const { enabled, url, key } = sbCfg();
    if (!enabled) return null;
    try {
      const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
      if (!res.ok) {
        saveSession(null);
        return null;
      }
      const next = await res.json();
      saveSession(next);
      return getSession();
    } catch {
      return s;
    }
  }

  function publicHeaders(extra = {}) {
    const { key } = sbCfg();
    return { apikey: key, 'Content-Type': 'application/json', ...extra };
  }

  async function authHeaders(extra = {}) {
    const { key } = sbCfg();
    const s = await ensureFreshSession();
    if (!s || !s.access_token) throw new Error('Session expirée. Reconnectez-vous.');
    return {
      apikey: key,
      Authorization: `Bearer ${s.access_token}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async function signIn(email, password) {
    const { enabled, url, key } = sbCfg();
    if (!enabled) throw new Error('Supabase non configuré.');
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(data.msg || data.error_description || 'Email ou mot de passe incorrect.');
    }
    saveSession(data);
    return getSession();
  }

  async function signOut() {
    const { enabled, url, key } = sbCfg();
    const s = getSession();
    if (enabled && s && s.access_token) {
      try {
        await fetch(`${url}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: key, Authorization: `Bearer ${s.access_token}` },
        });
      } catch {
        // ignore network error on logout
      }
    }
    saveSession(null);
  }

  async function checkAdminAccess() {
    const { enabled, url, restaurantId } = sbCfg();
    if (!enabled) return false;
    try {
      const headers = await authHeaders();
      const res = await fetch(
        `${url}/rest/v1/rpc/is_restaurant_admin`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ p_restaurant_id: restaurantId }),
        }
      );
      if (!res.ok) return false;
      const allowed = await res.json();
      return allowed === true;
    } catch {
      return false;
    }
  }

  /* ---- Lecture publique du menu depuis Supabase ---- */
  function isRemoteReady() {
    return remoteReady;
  }

  function mapRemoteRestaurant(row) {
    if (!row) return null;
    const def = window.APP_CONFIG.defaultRestaurant;
    return {
      ...def,
      id: row.id,
      nom: row.nom,
      slug: row.slug,
      sousTitre: row.sous_titre || def.sousTitre,
      whatsapp: row.whatsapp,
      telephone: row.telephone || def.telephone,
      horaires: row.horaires || def.horaires,
      couleur: row.couleur || '#C48A18',
      nb_tables: row.nb_tables || 20,
      publicUrl: row.public_url || def.publicUrl,
      logo: row.logo || null,
    };
  }

  function mapRemotePlat(row) {
    return {
      id: row.id,
      slug_key: row.slug_key,
      categorie_id: row.categorie_id,
      nom: row.nom,
      description: row.description || '',
      prix_fcfa: Number(row.prix_fcfa) || 0,
      variantes: Array.isArray(row.variantes) && row.variantes.length ? row.variantes : null,
      accompagnementOffert: Boolean(row.accompagnement_offert),
      photo_url: safeUrl(row.photo_url, '/assets/images/tchep.jpg'),
      badge: row.badge || null,
      disponible: row.disponible !== false,
      ordre: Number(row.ordre) || 0,
    };
  }

  async function loadRemoteMenu() {
    const { enabled, url, restaurantId } = sbCfg();
    if (!enabled) return false;
    const rid = encodeURIComponent(restaurantId);
    try {
      const [restRes, catRes, platRes] = await Promise.all([
        fetch(`${url}/rest/v1/restaurants?id=eq.${rid}&select=*&limit=1`, { headers: publicHeaders() }),
        fetch(`${url}/rest/v1/categories?restaurant_id=eq.${rid}&actif=eq.true&order=ordre.asc`, { headers: publicHeaders() }),
        fetch(`${url}/rest/v1/plats?restaurant_id=eq.${rid}&order=ordre.asc,nom.asc`, { headers: publicHeaders() }),
      ]);

      if (!restRes.ok || !catRes.ok || !platRes.ok) {
        remoteReady = false;
        return false;
      }

      const [restRows, catRows, platRows] = await Promise.all([
        restRes.json(),
        catRes.json(),
        platRes.json(),
      ]);

      if (!Array.isArray(restRows) || restRows.length === 0) {
        remoteReady = false;
        return false;
      }

      remoteRestaurant = mapRemoteRestaurant(restRows[0]);
      remoteCategories = Array.isArray(catRows) ? catRows : [];
      remotePlats = Array.isArray(platRows) ? platRows.map(mapRemotePlat) : [];
      remoteReady = true;
      return true;
    } catch {
      remoteReady = false;
      return false;
    }
  }

  /* ---- Accesseurs unifiés (Supabase si prêt, sinon local) ---- */
  function getRestaurant() {
    if (remoteReady && remoteRestaurant) return remoteRestaurant;
    const saved = safeRead(KEYS.restaurant, null);
    return { ...window.APP_CONFIG.defaultRestaurant, ...(saved || {}) };
  }

  function getCategories() {
    if (remoteReady && remoteCategories && remoteCategories.length > 0) return remoteCategories;
    return window.APP_CONFIG.categories;
  }

  function getAvailabilityMap() {
    return safeRead(KEYS.availability, {});
  }

  function getPlats() {
    if (remoteReady && remotePlats) return remotePlats;
    const avail = getAvailabilityMap();
    return window.APP_CONFIG.plats.map((p) => ({
      ...p,
      disponible: Object.prototype.hasOwnProperty.call(avail, p.id) ? Boolean(avail[p.id]) : p.disponible,
    }));
  }

  function saveRestaurant(patch) {
    const next = { ...getRestaurant(), ...patch };
    safeWrite(KEYS.restaurant, next);
    if (remoteReady && remoteRestaurant) remoteRestaurant = next;
    return next;
  }

  async function saveRestaurantRemote(patch) {
    const { url, restaurantId } = sbCfg();
    const headers = await authHeaders({ Prefer: 'return=representation' });
    const cleanWhatsapp = String(patch.whatsapp || '').replace(/[\s\-().]/g, '');
    if (!/^\+?[1-9][0-9]{7,14}$/.test(cleanWhatsapp)) {
      throw new Error('Numéro WhatsApp invalide (format international ex. +2250172134141).');
    }
    const cleanColor = /^#[0-9A-Fa-f]{6}$/.test(patch.couleur || '') ? patch.couleur : '#C48A18';
    const safePublicUrl = patch.publicUrl ? sanitizeHttpBaseUrl(patch.publicUrl, '') : '';
    if (patch.publicUrl && !safePublicUrl) {
      throw new Error('URL publique invalide (doit commencer par https://).');
    }
    const body = {
      nom: clampText(patch.nom, 80),
      sous_titre: clampText(patch.sousTitre, 140),
      horaires: clampText(patch.horaires, 120),
      whatsapp: cleanWhatsapp,
      telephone: clampText(patch.telephone, 30),
      couleur: cleanColor,
      nb_tables: Math.max(1, Math.min(200, Math.round(Number(patch.nb_tables) || 20))),
      public_url: safePublicUrl || undefined,
    };
    const res = await fetch(`${url}/rest/v1/restaurants?id=eq.${encodeURIComponent(restaurantId)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('Erreur lors de la sauvegarde sur Supabase.');
    const rows = await res.json();
    if (rows[0]) remoteRestaurant = mapRemoteRestaurant(rows[0]);
    return remoteRestaurant;
  }

  function setPlatDisponible(platId, disponible) {
    const map = getAvailabilityMap();
    map[platId] = Boolean(disponible);
    safeWrite(KEYS.availability, map);
  }

  /* ---- CRUD Plats & Upload Photo (Admin Supabase) ---- */
  async function createPlatRemote(payload) {
    const { url, restaurantId } = sbCfg();
    const headers = await authHeaders({ Prefer: 'return=representation' });
    const nom = clampText(payload.nom, 120);
    if (!nom) throw new Error('Le nom du plat est requis.');
    const body = {
      restaurant_id: restaurantId,
      categorie_id: payload.categorie_id,
      slug_key: `${slugify(nom)}-${Date.now().toString(36).slice(-4)}`,
      nom,
      description: clampText(payload.description, 400) || null,
      prix_fcfa: Math.max(0, Math.min(10000000, Math.round(Number(payload.prix_fcfa) || 0))),
      variantes: payload.variantes && payload.variantes.length ? payload.variantes : null,
      accompagnement_offert: Boolean(payload.accompagnementOffert),
      photo_url: safeUrl(payload.photo_url, '/assets/images/tchep.jpg'),
      badge: clampText(payload.badge, 40) || null,
      disponible: payload.disponible !== false,
      ordre: 99,
    };
    const res = await fetch(`${url}/rest/v1/plats`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Impossible de créer le plat.');
    }
    const rows = await res.json();
    const created = mapRemotePlat(rows[0]);
    if (remotePlats) remotePlats.push(created);
    return created;
  }

  async function updatePlatRemote(platId, patch) {
    const { url } = sbCfg();
    const headers = await authHeaders({ Prefer: 'return=representation' });
    const body = {};
    if ('nom' in patch) body.nom = clampText(patch.nom, 120);
    if ('categorie_id' in patch) body.categorie_id = patch.categorie_id;
    if ('description' in patch) body.description = clampText(patch.description, 400) || null;
    if ('prix_fcfa' in patch) body.prix_fcfa = Math.max(0, Math.min(10000000, Math.round(Number(patch.prix_fcfa) || 0)));
    if ('variantes' in patch) body.variantes = patch.variantes && patch.variantes.length ? patch.variantes : null;
    if ('accompagnementOffert' in patch) body.accompagnement_offert = Boolean(patch.accompagnementOffert);
    if ('photo_url' in patch) body.photo_url = safeUrl(patch.photo_url, '/assets/images/tchep.jpg');
    if ('badge' in patch) body.badge = clampText(patch.badge, 40) || null;
    if ('disponible' in patch) body.disponible = Boolean(patch.disponible);

    const res = await fetch(`${url}/rest/v1/plats?id=eq.${encodeURIComponent(platId)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Impossible de modifier le plat.');
    }
    const rows = await res.json();
    const updated = mapRemotePlat(rows[0]);
    if (remotePlats) {
      const idx = remotePlats.findIndex((p) => p.id === platId);
      if (idx !== -1) remotePlats[idx] = updated;
    }
    return updated;
  }

  async function deletePlatRemote(platId) {
    const { url } = sbCfg();
    const headers = await authHeaders();
    const res = await fetch(`${url}/rest/v1/plats?id=eq.${encodeURIComponent(platId)}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) throw new Error('Impossible de supprimer le plat.');
    if (remotePlats) {
      remotePlats = remotePlats.filter((p) => p.id !== platId);
    }
  }

  const ALLOWED_IMAGE_MIME = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  };
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  async function uploadDishPhoto(file) {
    if (!file) throw new Error('Aucun fichier sélectionné.');
    const mime = String(file.type || '').toLowerCase();
    const ext = ALLOWED_IMAGE_MIME[mime];
    if (!ext) {
      throw new Error('Format non autorisé. Utilisez uniquement JPG, PNG ou WEBP.');
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error('Image trop volumineuse (maximum 5 Mo).');
    }
    const { url, restaurantId, key } = sbCfg();
    const s = await ensureFreshSession();
    if (!s || !s.access_token) throw new Error('Connectez-vous pour importer une photo.');
    const rand = (window.crypto && window.crypto.getRandomValues)
      ? Array.from(window.crypto.getRandomValues(new Uint8Array(6))).map((b) => b.toString(16).padStart(2, '0')).join('')
      : Math.random().toString(36).slice(2, 10);
    const path = `${encodeURIComponent(restaurantId)}/plats/${Date.now()}-${rand}.${ext}`;
    const res = await fetch(`${url}/storage/v1/object/restaurant-assets/${path}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${s.access_token}`,
        'Content-Type': mime,
        'x-upsert': 'false',
      },
      body: file,
    });
    if (!res.ok) throw new Error('Échec de l’import de la photo (vérifiez le bucket Storage).');
    return `${url}/storage/v1/object/public/restaurant-assets/${path}`;
  }

  /* ---- Commandes ---- */
  function getOrders() {
    const list = safeRead(KEYS.orders, []);
    return Array.isArray(list) ? list : [];
  }

  function seedDemoOrderIfEmpty() {
    const existing = safeRead(KEYS.orders, null);
    if (existing !== null) return;
    safeWrite(KEYS.orders, []);
  }

  async function fetchAdminOrders({ limit = 500 } = {}) {
    const { url, restaurantId } = sbCfg();
    const headers = await authHeaders();
    const safeLimit = Math.max(1, Math.min(1000, Math.round(Number(limit) || 500)));
    const res = await fetch(
      `${url}/rest/v1/commandes?restaurant_id=eq.${encodeURIComponent(restaurantId)}&order=created_at.desc&limit=${safeLimit}`,
      { headers }
    );
    if (!res.ok) throw new Error('Impossible de charger les commandes.');
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  }

  function parseClientFromNote(rawNote) {
    const text = String(rawNote || '').trim();
    const empty = {
      clientName: '',
      orderMode: 'table',
      phone: '',
      pickupTime: '',
      paymentMethod: '',
      noteText: '',
    };
    if (!text) return empty;

    // Supporte "Client : Nom | Mode : À emporter | Tél : ... | Retrait : ... | Paiement : ... | note"
    if (!/^Client\s*:/i.test(text) && !/^Mode\s*:/i.test(text) && !/^Paiement\s*:/i.test(text)) {
      return { ...empty, noteText: text };
    }

    const parts = text.split(/\s*\|\s*/);
    const out = { ...empty };
    const extra = [];
    for (const part of parts) {
      const mClient = part.match(/^Client\s*:\s*(.+)$/i);
      const mMode = part.match(/^Mode\s*:\s*(.+)$/i);
      const mTel = part.match(/^T[eé]l\s*:\s*(.+)$/i);
      const mRetrait = part.match(/^Retrait\s*:\s*(.+)$/i);
      const mPay = part.match(/^Paiement\s*:\s*(.+)$/i);
      if (mClient) out.clientName = mClient[1].trim();
      else if (mMode) {
        out.orderMode = /emporter/i.test(mMode[1]) ? 'emporter' : 'table';
      } else if (mTel) out.phone = mTel[1].trim();
      else if (mRetrait) out.pickupTime = mRetrait[1].trim();
      else if (mPay) {
        out.paymentMethod = /caisse|esp[eè]ces|retrait/i.test(mPay[1]) ? 'caisse' : 'mobile';
      } else if (part.trim()) extra.push(part.trim());
    }
    out.noteText = extra.join(' | ');
    return out;
  }

  function composeOrderNote({ clientName = '', orderMode = 'table', phone = '', pickupTime = '', paymentMethod = '', noteClient = '' }) {
    const clean = (v, maxLen = 80) => clampText(v, maxLen).replace(/[|\r\n]+/g, ' ');
    const segments = [];
    const name = clean(clientName, 60);
    const tel = clean(phone, 25);
    const pickup = clean(pickupTime, 40);
    const note = clean(noteClient, 300);

    if (name) segments.push(`Client : ${name}`);
    if (orderMode === 'emporter') {
      segments.push('Mode : À emporter');
      if (tel) segments.push(`Tél : ${tel}`);
      if (pickup) segments.push(`Retrait : ${pickup}`);
    }
    if (paymentMethod === 'caisse') {
      segments.push(orderMode === 'emporter' ? 'Paiement : À la caisse (au retrait)' : 'Paiement : À la caisse');
    } else if (paymentMethod === 'mobile') {
      segments.push('Paiement : Mobile Money (SasPay)');
    }
    if (note) segments.push(note);
    return segments.length ? segments.join(' | ').slice(0, 500) : null;
  }

  async function createOrder({ tableNum, items, noteClient, clientName = '', orderMode = 'table', phone = '', pickupTime = '', paymentMethod = '' }) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('Votre panier est vide.');
    }
    if (items.length > 40) {
      throw new Error('Maximum 40 lignes par commande.');
    }
    const cleanName = clampText(clientName, 60);
    const isTakeaway = orderMode === 'emporter';
    const safeTable = isTakeaway ? 1 : Math.max(1, Math.min(200, Math.round(Number(tableNum) || 1)));
    const composedNote = composeOrderNote({
      clientName: cleanName,
      orderMode: isTakeaway ? 'emporter' : 'table',
      phone,
      pickupTime,
      paymentMethod,
      noteClient,
    });
    const cleanItems = items.map((item) => {
      const qty = Math.max(1, Math.min(50, Math.round(Number(item.quantite) || 1)));
      const price = Math.max(0, Math.min(10000000, Math.round(Number(item.prix_fcfa) || 0)));
      return {
        plat_id: item.plat_id || item.id,
        variant_id: item.variant_id || null,
        side: item.side ? clampText(item.side, 60) : null,
        nom: clampText(item.displayName || item.nom, 140),
        prix_fcfa: price,
        quantite: qty,
        sous_total_fcfa: price * qty,
      };
    });
    const totalFcfa = cleanItems.reduce((sum, i) => sum + i.sous_total_fcfa, 0);

    // Enregistrement sécurisé côté serveur via RPC Supabase
    if (remoteReady) {
      const { url, restaurantId } = sbCfg();
      try {
        const rpcPayload = {
          p_restaurant_id: restaurantId,
          p_table_num: safeTable,
          p_items: cleanItems.map((i) => ({
            plat_id: i.plat_id,
            variant_id: i.variant_id,
            side: i.side,
            quantite: i.quantite,
          })),
          p_note_client: composedNote,
        };
        let res = await fetch(`${url}/rest/v1/rpc/creer_commande`, {
          method: 'POST',
          headers: publicHeaders(),
          body: JSON.stringify(rpcPayload),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          if (errData && (errData.code === 'PGRST203' || /Could not choose the best candidate function/i.test(errData.message || ''))) {
            res = await fetch(`${url}/rest/v1/rpc/creer_commande`, {
              method: 'POST',
              headers: publicHeaders(),
              body: JSON.stringify({
                ...rpcPayload,
                p_mode_paiement: paymentMethod || null,
                p_reference_paiement: null,
                p_transaction_ref: null,
              }),
            });
          }
        }
        if (res.ok) {
          const row = await res.json();
          if (channel) channel.postMessage({ key: KEYS.orders, at: Date.now(), remote: true });
          return {
            ...row,
            client_nom: cleanName || parseClientFromNote(row.note_client).clientName,
            order_mode: isTakeaway ? 'emporter' : 'table',
          };
        }
      } catch (err) {
        console.warn('Fallback local pour la commande :', err);
      }
    }

    // Secours local pour ne jamais bloquer la commande WhatsApp
    const orders = getOrders();
    const lastNum = orders.reduce((max, o) => Math.max(max, Number(o.numero_commande) || 100), 100);
    const order = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      numero_commande: lastNum + 1,
      table_num: safeTable,
      items_json: cleanItems,
      total_fcfa: totalFcfa,
      statut: 'en_attente',
      note_client: composedNote,
      client_nom: cleanName || null,
      order_mode: isTakeaway ? 'emporter' : 'table',
      created_at: new Date().toISOString(),
    };
    orders.unshift(order);
    safeWrite(KEYS.orders, orders);
    return order;
  }

  function updateOrderStatus(orderId, nextStatus) {
    const orders = getOrders();
    const idx = orders.findIndex((o) => o.id === orderId);
    if (idx === -1) return null;
    orders[idx] = { ...orders[idx], statut: nextStatus, updated_at: new Date().toISOString() };
    safeWrite(KEYS.orders, orders);
    return orders[idx];
  }

  async function patchOrderStatusRaw(orderId, statusValue, forceRefresh = false) {
    const { url, key } = sbCfg();
    let headers;
    if (forceRefresh) {
      const cur = getSession();
      if (cur && cur.refresh_token) {
        const refRes = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { apikey: key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: cur.refresh_token }),
        });
        if (refRes.ok) {
          saveSession(await refRes.json());
        } else {
          saveSession(null);
          throw new Error('Session expirée. Déconnectez-vous puis reconnectez-vous.');
        }
      }
    }
    headers = await authHeaders({ Prefer: 'return=representation' });
    const res = await fetch(`${url}/rest/v1/commandes?id=eq.${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ statut: statusValue }),
    });
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { res, json, text };
  }

  function extractSupabaseErr(json, text, status) {
    const msg =
      (json && (json.message || json.error_description || json.error || json.hint || json.details)) ||
      String(text || '').slice(0, 140) ||
      '';
    const clean = String(msg).replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
    return clean ? `Mise à jour impossible (${status}) : ${clean}` : `Mise à jour du statut impossible (${status}).`;
  }

  async function updateOrderStatusRemote(orderId, nextStatus) {
    let attempt = await patchOrderStatusRaw(orderId, nextStatus, false);

    // 1. Si le jeton a expiré côté serveur (401), rafraîchir et réessayer une fois
    if (attempt.res.status === 401) {
      attempt = await patchOrderStatusRaw(orderId, nextStatus, true);
    }

    // 2. Si erreur 400/422 en passant à 'prete', gérer un éventuel enum 'pret' ou une transition par étape
    if (!attempt.res.ok && nextStatus === 'prete' && (attempt.res.status === 400 || attempt.res.status === 422)) {
      const code = String((attempt.json && attempt.json.code) || '');
      const msg = String((attempt.json && attempt.json.message) || '');

      if (code === '22P02' || /invalid input value for enum/i.test(msg)) {
        const retryPret = await patchOrderStatusRaw(orderId, 'pret', false);
        if (retryPret.res.ok) {
          attempt = retryPret;
        }
      } else {
        // Certaines bases imposent la transition en_attente -> en_preparation -> prete
        const step1 = await patchOrderStatusRaw(orderId, 'en_preparation', false);
        if (step1.res.ok) {
          let step2 = await patchOrderStatusRaw(orderId, 'prete', false);
          if (!step2.res.ok && step2.json && step2.json.code === '22P02') {
            step2 = await patchOrderStatusRaw(orderId, 'pret', false);
          }
          attempt = step2;
        }
      }
    }

    if (!attempt.res.ok) {
      throw new Error(extractSupabaseErr(attempt.json, attempt.text, attempt.res.status));
    }

    const rows = Array.isArray(attempt.json) ? attempt.json : [];
    if (rows.length === 0) {
      throw new Error('Aucune commande modifiée. Reconnectez-vous à /admin ou vérifiez vos droits.');
    }
    return rows[0];
  }

  async function deleteOrderRemote(orderId) {
    const { url } = sbCfg();
    const headers = await authHeaders();
    const res = await fetch(`${url}/rest/v1/commandes?id=eq.${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) throw new Error('Suppression impossible.');
  }

  function clearOrders() {
    safeWrite(KEYS.orders, []);
  }

  function buildWhatsAppUrl(order, restaurant) {
    const phone = String(restaurant.whatsapp || '+2250172134141').replace(/[^\d]/g, '');
    const parsed = parseClientFromNote(order.note_client);
    const clientName = order.client_nom || parsed.clientName;
    const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
    const noteText = parsed.noteText;
    const lines = [
      isTakeaway
        ? `*🛍️ Commande À EMPORTER #${order.numero_commande} — ${restaurant.nom}*`
        : `*Nouvelle commande #${order.numero_commande} — ${restaurant.nom}*`,
    ];
    if (isTakeaway) {
      lines.push('🛍️ *Mode : À emporter*');
      if (parsed.pickupTime) lines.push(`⏰ *Retrait prévu : ${parsed.pickupTime}*`);
      if (parsed.phone) lines.push(`📞 *Téléphone : ${parsed.phone}*`);
    } else {
      lines.push(`📍 *Table ${order.table_num}*`);
    }
    if (clientName) {
      lines.push(`👤 *Client : ${clientName}*`);
    }
    if (order.paiement_statut === 'paye') {
      lines.push('💳 *Paiement : Payée en ligne (Mobile Money)*');
    } else if (parsed.paymentMethod === 'caisse') {
      lines.push(isTakeaway ? '💵 *Paiement : À la caisse (au retrait)*' : '💵 *Paiement : À la caisse*');
    } else if (parsed.paymentMethod === 'mobile') {
      lines.push('💳 *Paiement : Mobile Money (SasPay)*');
    }
    lines.push(
      '',
      ...(order.items_json || []).map(
        (i) => `• ${i.quantite}x ${i.nom} — ${formatFCFA(i.sous_total_fcfa)}`
      )
    );
    if (noteText) {
      lines.push('', `📝 Note : ${noteText}`);
    }
    lines.push('', `*Total : ${formatFCFA(order.total_fcfa)}*`);
    return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
  }

  /* ---- Réservations de table à distance ---- */
  function getReservations() {
    const list = safeRead(KEYS.reservations, []);
    return Array.isArray(list) ? list : [];
  }

  async function fetchAdminReservations() {
    const { url, restaurantId } = sbCfg();
    const headers = await authHeaders();
    const res = await fetch(
      `${url}/rest/v1/reservations?restaurant_id=eq.${encodeURIComponent(restaurantId)}&order=date_reservation.asc,heure_reservation.asc,created_at.desc&limit=200`,
      { headers }
    );
    if (!res.ok) {
      const err = new Error('Table reservations absente.');
      err.code = 'RESERVATIONS_TABLE_MISSING';
      throw err;
    }
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  }

  async function createReservation({ clientNom, telephone, dateReservation, heureReservation, nbPersonnes, note }) {
    const cleanNom = clampText(clientNom, 60);
    const cleanTel = clampText(telephone, 25);
    const cleanDate = clampText(dateReservation, 10);
    const cleanHeure = clampText(heureReservation, 5);
    const guests = Math.max(1, Math.min(50, Math.round(Number(nbPersonnes) || 2)));
    const cleanNote = clampText(note, 300) || null;

    if (cleanNom.length < 2) throw new Error('Nom du client requis.');
    if (cleanTel.replace(/[^\d]/g, '').length < 6) throw new Error('Téléphone invalide.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) throw new Error('Date invalide.');
    if (!/^\d{2}:\d{2}$/.test(cleanHeure)) throw new Error('Heure invalide.');

    if (remoteReady) {
      const { url, restaurantId } = sbCfg();
      try {
        const res = await fetch(`${url}/rest/v1/rpc/creer_reservation`, {
          method: 'POST',
          headers: publicHeaders(),
          body: JSON.stringify({
            p_restaurant_id: restaurantId,
            p_client_nom: cleanNom,
            p_telephone: cleanTel,
            p_date_reservation: cleanDate,
            p_heure_reservation: cleanHeure,
            p_nb_personnes: guests,
            p_note: cleanNote,
          }),
        });
        if (res.ok) {
          const row = await res.json();
          if (channel) channel.postMessage({ key: KEYS.reservations, at: Date.now(), remote: true });
          return row;
        }
      } catch (err) {
        console.warn('Fallback local pour la réservation :', err);
      }
    }

    const list = getReservations();
    const lastNum = list.reduce((max, r) => Math.max(max, Number(r.numero_reservation) || 200), 200);
    const created = {
      id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      numero_reservation: lastNum + 1,
      client_nom: cleanNom,
      telephone: cleanTel,
      date_reservation: cleanDate,
      heure_reservation: cleanHeure,
      nb_personnes: guests,
      note: cleanNote,
      statut: 'en_attente',
      created_at: new Date().toISOString(),
    };
    list.unshift(created);
    safeWrite(KEYS.reservations, list);
    return created;
  }

  function updateReservationStatus(id, nextStatus) {
    const list = getReservations();
    const idx = list.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], statut: nextStatus, updated_at: new Date().toISOString() };
    safeWrite(KEYS.reservations, list);
    return list[idx];
  }

  async function updateReservationStatusRemote(id, nextStatus) {
    const { url } = sbCfg();
    const headers = await authHeaders({ Prefer: 'return=representation' });
    const res = await fetch(`${url}/rest/v1/reservations?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ statut: nextStatus }),
    });
    if (!res.ok) throw new Error('Mise à jour de la réservation impossible.');
    return (await res.json())[0];
  }

  async function deleteReservationRemote(id) {
    const { url } = sbCfg();
    const headers = await authHeaders();
    const res = await fetch(`${url}/rest/v1/reservations?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok) throw new Error('Suppression impossible.');
  }

  function buildReservationWhatsAppUrl(reservation, restaurant) {
    const phone = String(restaurant.whatsapp || '+2250172134141').replace(/[^\d]/g, '');
    const lines = [
      `*📅 Nouvelle réservation de table #${reservation.numero_reservation || ''} — ${restaurant.nom}*`,
      `👤 *Client : ${reservation.client_nom}*`,
      `📞 *Téléphone : ${reservation.telephone}*`,
      `🗓️ *Date : ${reservation.date_reservation}*`,
      `⏰ *Heure : ${reservation.heure_reservation}*`,
      `👥 *Personnes : ${reservation.nb_personnes}*`,
    ];
    if (reservation.note) {
      lines.push(`📝 Note : ${reservation.note}`);
    }
    return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
  }

  /* ---- Notifications temps réel Supabase Realtime (WebSocket natif) ---- */
  function subscribeOrdersRealtime(onInsert, onChange, onReservationInsert, includeReservations = false) {
    const { enabled, url, key, restaurantId } = sbCfg();
    const s = getSession();
    if (!enabled || !s || !s.access_token || !('WebSocket' in window)) return () => {};

    let closed = false;
    let ws = null;
    let hbTimer = null;
    let reconnTimer = null;
    let refCounter = 1;
    const topic = `realtime:public:commandes:restaurant_id=eq.${restaurantId}`;

    function connect() {
      if (closed) return;
      const wsBase = url.replace(/^http/i, 'ws');
      const wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        return;
      }

      ws.addEventListener('open', () => {
        const changes = [
          { event: 'INSERT', schema: 'public', table: 'commandes', filter: `restaurant_id=eq.${restaurantId}` },
          { event: 'UPDATE', schema: 'public', table: 'commandes', filter: `restaurant_id=eq.${restaurantId}` },
        ];
        if (includeReservations) {
          changes.push(
            { event: 'INSERT', schema: 'public', table: 'reservations', filter: `restaurant_id=eq.${restaurantId}` },
            { event: 'UPDATE', schema: 'public', table: 'reservations', filter: `restaurant_id=eq.${restaurantId}` }
          );
        }
        const joinMsg = {
          topic,
          event: 'phx_join',
          payload: {
            config: {
              postgres_changes: changes,
            },
            access_token: s.access_token,
          },
          ref: String(refCounter++),
        };
        ws.send(JSON.stringify(joinMsg));
        clearInterval(hbTimer);
        hbTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(refCounter++) }));
          }
        }, 25000);
      });

      ws.addEventListener('message', (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.event === 'postgres_changes' && msg.payload && msg.payload.data) {
            const data = msg.payload.data;
            if (data.table === 'reservations') {
              if (data.type === 'INSERT' && data.record && typeof onReservationInsert === 'function') {
                onReservationInsert(data.record);
              } else if (typeof onChange === 'function') {
                onChange(data);
              }
            } else if (data.type === 'INSERT' && data.record && typeof onInsert === 'function') {
              onInsert(data.record);
            } else if (typeof onChange === 'function') {
              onChange(data);
            }
          }
        } catch {
          // ignore non-json frames
        }
      });

      ws.addEventListener('close', () => {
        clearInterval(hbTimer);
        if (!closed) {
          reconnTimer = setTimeout(connect, 6000);
        }
      });
      ws.addEventListener('error', () => {
        try { ws.close(); } catch { /* ignore */ }
      });
    }

    connect();
    return () => {
      closed = true;
      clearInterval(hbTimer);
      clearTimeout(reconnTimer);
      if (ws) {
        try { ws.close(); } catch { /* ignore */ }
      }
    };
  }

  function subscribe(callback) {
    const onStorage = (e) => {
      if (Object.values(KEYS).includes(e.key)) {
        callback({ key: e.key });
      }
    };
    window.addEventListener('storage', onStorage);
    const onMessage = (e) => callback(e.data || {});
    if (channel) channel.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('storage', onStorage);
      if (channel) channel.removeEventListener('message', onMessage);
    };
  }

  return {
    KEYS,
    sbCfg,
    isRemoteReady,
    loadRemoteMenu,
    formatFCFA,
    clampText,
    safeUrl,
    sanitizeHttpBaseUrl,
    csvSafe,
    applyTheme,
    getSession,
    signIn,
    signOut,
    checkAdminAccess,
    getRestaurant,
    getCategories,
    saveRestaurant,
    saveRestaurantRemote,
    getPlats,
    setPlatDisponible,
    createPlatRemote,
    updatePlatRemote,
    deletePlatRemote,
    uploadDishPhoto,
    getOrders,
    fetchAdminOrders,
    seedDemoOrderIfEmpty,
    parseClientFromNote,
    createOrder,
    updateOrderStatus,
    updateOrderStatusRemote,
    deleteOrderRemote,
    clearOrders,
    buildWhatsAppUrl,
    getReservations,
    fetchAdminReservations,
    createReservation,
    updateReservationStatus,
    updateReservationStatusRemote,
    deleteReservationRemote,
    buildReservationWhatsAppUrl,
    subscribeOrdersRealtime,
    subscribe,
  };
})();
