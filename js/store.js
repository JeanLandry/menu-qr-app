/* ============================================================================
   Couche de données partagée (localStorage + BroadcastChannel + option Supabase)
   Synchronise instantanément le Menu client (/) et le Dashboard (/admin).
   ============================================================================ */

window.AppStore = (() => {
  // v2 : évite les anciennes données en cache (ex: Maquis de la Lagune)
  const KEYS = {
    restaurant: 'mqr_pdv_restaurant_v2',
    availability: 'mqr_pdv_plats_availability_v2',
    orders: 'mqr_pdv_commandes_v2',
  };

  const CHANNEL_NAME = 'mqr_pdv_live_sync_v2';
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL_NAME) : null;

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

  function getRestaurant() {
    const saved = safeRead(KEYS.restaurant, null);
    return { ...window.APP_CONFIG.defaultRestaurant, ...(saved || {}) };
  }

  function saveRestaurant(patch) {
    const next = { ...getRestaurant(), ...patch };
    safeWrite(KEYS.restaurant, next);
    return next;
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

  function getAvailabilityMap() {
    return safeRead(KEYS.availability, {});
  }

  function getPlats() {
    const avail = getAvailabilityMap();
    return window.APP_CONFIG.plats.map((p) => ({
      ...p,
      disponible: Object.prototype.hasOwnProperty.call(avail, p.id) ? Boolean(avail[p.id]) : p.disponible,
    }));
  }

  function setPlatDisponible(platId, disponible) {
    const map = getAvailabilityMap();
    map[platId] = Boolean(disponible);
    safeWrite(KEYS.availability, map);
  }

  function getOrders() {
    const list = safeRead(KEYS.orders, []);
    return Array.isArray(list) ? list : [];
  }

  function seedDemoOrderIfEmpty() {
    const existing = safeRead(KEYS.orders, null);
    if (existing !== null) return;
    const sample = [
      {
        id: 'cmd-demo-101',
        numero_commande: 101,
        table_num: 4,
        items_json: [
          {
            plat_id: 'tchep-poulet',
            nom: 'Tchep au poulet (½ poulet)',
            prix_fcfa: 6000,
            quantite: 1,
            sous_total_fcfa: 6000,
          },
          {
            plat_id: 'jus-bissap',
            nom: 'Bissap',
            prix_fcfa: 1000,
            quantite: 2,
            sous_total_fcfa: 2000,
          },
        ],
        total_fcfa: 8000,
        statut: 'en_preparation',
        note_client: 'Piment à part s’il vous plaît.',
        created_at: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
      },
    ];
    safeWrite(KEYS.orders, sample);
  }

  async function createOrder({ tableNum, items, noteClient }) {
    const cleanItems = items.map((item) => ({
      plat_id: item.plat_id || item.id,
      nom: item.displayName || item.nom,
      prix_fcfa: item.prix_fcfa,
      quantite: item.quantite,
      sous_total_fcfa: item.prix_fcfa * item.quantite,
    }));
    const totalFcfa = cleanItems.reduce((sum, i) => sum + i.sous_total_fcfa, 0);

    // Mode Supabase (optionnel pour la production)
    if (window.APP_CONFIG.useSupabase && window.APP_CONFIG.supabaseUrl && window.APP_CONFIG.supabaseAnonKey) {
      const res = await fetch(`${window.APP_CONFIG.supabaseUrl}/rest/v1/rpc/creer_commande`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: window.APP_CONFIG.supabaseAnonKey,
          Authorization: `Bearer ${window.APP_CONFIG.supabaseAnonKey}`,
        },
        body: JSON.stringify({
          p_restaurant_id: window.APP_CONFIG.restaurantId,
          p_table_num: tableNum,
          p_items: cleanItems.map((i) => ({ plat_id: i.plat_id, quantite: i.quantite })),
          p_note_client: noteClient || null,
        }),
      });
      if (!res.ok) {
        throw new Error(`Erreur serveur Supabase (${res.status})`);
      }
      return await res.json();
    }

    // Mode local instantané (synchronisé avec /admin)
    const orders = getOrders();
    const lastNum = orders.reduce((max, o) => Math.max(max, Number(o.numero_commande) || 100), 100);
    const order = {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      numero_commande: lastNum + 1,
      table_num: tableNum,
      items_json: cleanItems,
      total_fcfa: totalFcfa,
      statut: 'en_attente',
      note_client: (noteClient || '').trim() || null,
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

  function clearOrders() {
    safeWrite(KEYS.orders, []);
  }

  function buildWhatsAppUrl(order, restaurant) {
    const phone = String(restaurant.whatsapp || '+2250172134141').replace(/[^\d]/g, '');
    const lines = [
      `*Nouvelle commande #${order.numero_commande} — ${restaurant.nom}*`,
      `📍 *Table ${order.table_num}*`,
      '',
      ...order.items_json.map(
        (i) => `• ${i.quantite}x ${i.nom} — ${formatFCFA(i.sous_total_fcfa)}`
      ),
    ];
    if (order.note_client) {
      lines.push('', `📝 Note : ${order.note_client}`);
    }
    lines.push('', `*Total : ${formatFCFA(order.total_fcfa)}*`);
    return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
  }

  function subscribe(callback) {
    const onStorage = (e) => {
      if (Object.values(KEYS).includes(e.key)) {
        callback({ key: e.key });
      }
    };
    window.addEventListener('storage', onStorage);

    const onMessage = (e) => callback(e.data || {});
    if (channel) {
      channel.addEventListener('message', onMessage);
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      if (channel) channel.removeEventListener('message', onMessage);
    };
  }

  return {
    KEYS,
    formatFCFA,
    getRestaurant,
    saveRestaurant,
    applyTheme,
    getPlats,
    setPlatDisponible,
    getOrders,
    seedDemoOrderIfEmpty,
    createOrder,
    updateOrderStatus,
    clearOrders,
    buildWhatsAppUrl,
    subscribe,
  };
})();
