/* ============================================================================
   Tableau de bord /admin — Petit Dakar - Vridi
   - Véritable tableau de bord analytique (Journée / Semaine / Mois / Tout)
   - Notifications temps réel (Supabase Realtime WebSocket + polling + son
     Web Audio + bannière flottante + Notification API + badge onglet)
   - Suivi & validation des paiements Wave, Orange Money & Espèces à la table
   - CRUD Plats & Prix + upload photo Storage, QR Codes imprimables & Paramètres
   ============================================================================ */

(() => {
  const {
    KEYS,
    PAYMENT_LABELS,
    PAYMENT_STATUS_LABELS,
    loadRemoteMenu,
    formatFCFA,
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
    updateOrderStatus,
    updateOrderPaymentLocal,
    updateOrderStatusRemote,
    updateOrderPaymentRemote,
    deleteOrderRemote,
    clearOrders,
    buildWhatsAppUrl,
    subscribeOrdersRealtime,
    subscribe,
  } = window.AppStore;

  const STATUS_META = {
    all: { label: 'Toutes' },
    en_attente: { label: 'En attente', next: 'en_preparation', nextLabel: 'Préparer' },
    en_preparation: { label: 'En préparation', next: 'prete', nextLabel: 'Marquer prête' },
    prete: { label: 'Prête', next: 'servie', nextLabel: 'Marquer servie' },
    servie: { label: 'Servie' },
    annulee: { label: 'Annulée' },
  };

  const LOCAL_AUTH_KEY = 'mqr_pdv_admin_auth_v1';
  const PIN_HASH_KEY = 'mqr_pdv_admin_pin_hash_v1';
  const NOTIF_MUTE_KEY = 'mqr_pdv_admin_notif_on_v1';
  const BASE_TITLE = 'Espace privé /admin — Petit Dakar - Vridi';

  const state = {
    mode: 'local', // 'supabase' | 'local'
    restaurant: getRestaurant(),
    orders: [],
    activeTab: 'dashboard',
    dashPeriod: 'day', // 'day' | 'week' | 'month' | 'all'
    statusFilter: 'all',
    payFilter: 'all', // 'all' | 'wave' | 'orange_money' | 'especes' | 'unpaid_mobile'
    knownOrderIds: new Set(),
    initialLoaded: false,
    unreadCount: 0,
    notifEnabled: localStorage.getItem(NOTIF_MUTE_KEY) !== '0',
    pollTimer: null,
    stopRealtime: null,
    qr: {
      baseUrl: /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(window.location.origin)
        ? (getRestaurant().publicUrl || 'https://menu-qr-app-jxw8.vercel.app')
        : window.location.origin,
      start: 1,
      end: Math.min(20, Number(getRestaurant().nb_tables) || 20),
      layout: '2x2',
      cutGuides: true,
      showUrl: true,
      ecHigh: true,
    },
  };

  let dashboardBooted = false;
  let audioCtx = null;
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
    }[ch]));
  }

  function slugify(value) {
    return (value || 'petit-dakar-vridi')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'petit-dakar-vridi';
  }

  function getInitials(name) {
    const stop = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'd', 'l', 'et', 'au', 'aux', 'vridi']);
    const parts = (name || 'PD')
      .trim()
      .split(/[\s'\-–]+/)
      .filter((p) => p && !stop.has(p.toLowerCase()));
    const list = parts.length ? parts : (name || 'PD').trim().split(/[\s\-]+/).filter(Boolean);
    return list.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
  }

  function formatTime(iso) {
    try {
      return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  function formatDateShort(iso) {
    try {
      return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short' }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function downloadSvg(svgString, filename) {
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  /* ---- Système de notifications temps réel (son + bannière + badge + OS) ---- */
  function unlockAudio() {
    if (!('AudioContext' in window || 'webkitAudioContext' in window)) return;
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function playOrderChime() {
    if (!state.notifEnabled) return;
    try {
      unlockAudio();
      if (!audioCtx) return;
      const now = audioCtx.currentTime;
      const notes = [880, 1174.66, 1318.5]; // carillon chaleureux A5 -> D6 -> E6
      notes.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.11);
        gain.gain.setValueAtTime(0.0001, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.45);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.5);
      });
    } catch {
      // audio bloqué avant interaction utilisateur
    }
  }

  function updateNotifButtonUi() {
    const btn = $('btn-notif-toggle');
    const label = $('notif-toggle-label');
    if (!btn || !label) return;
    btn.classList.toggle('is-on', state.notifEnabled);
    btn.setAttribute('aria-pressed', state.notifEnabled ? 'true' : 'false');
    label.textContent = state.notifEnabled ? 'Alertes ON' : 'Alertes OFF';
  }

  function updateUnreadBadge() {
    const badge = $('nav-unread-badge');
    if (!badge) return;
    if (state.unreadCount > 0) {
      badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
      badge.classList.remove('hidden');
      document.title = `(${state.unreadCount}) Nouvelle commande ! · Petit Dakar`;
    } else {
      badge.classList.add('hidden');
      document.title = BASE_TITLE;
    }
  }

  function showLiveNotifCard(order) {
    const stack = $('live-notif-stack');
    if (!stack) return;
    const payLabel = PAYMENT_LABELS[order.mode_paiement] || 'À la table';
    const card = document.createElement('div');
    card.className = `live-notif-card is-${order.mode_paiement || 'especes'}`;
    card.innerHTML = `
      <div class="live-notif-main">
        <div class="live-notif-title">
          Nouvelle commande #${escapeHtml(order.numero_commande)} · Table ${escapeHtml(order.table_num)}
        </div>
        <div class="live-notif-sub tabular">
          ${formatFCFA(order.total_fcfa)} · ${escapeHtml(payLabel)}
        </div>
      </div>
      <div class="live-notif-actions">
        <button type="button" class="live-notif-btn">Voir</button>
        <button type="button" class="live-notif-close" aria-label="Fermer">×</button>
      </div>
    `;
    const removeCard = () => {
      card.classList.add('is-leaving');
      setTimeout(() => card.remove(), 220);
    };
    card.querySelector('.live-notif-btn').addEventListener('click', () => {
      removeCard();
      switchTab('orders');
    });
    card.querySelector('.live-notif-close').addEventListener('click', removeCard);
    stack.prepend(card);

    // Garde max 3 bannières visibles
    while (stack.children.length > 3) {
      stack.lastElementChild.remove();
    }
    setTimeout(removeCard, 12000);
  }

  function triggerNewOrderNotification(order, { isTest = false } = {}) {
    playOrderChime();
    if (!isTest) {
      if (state.activeTab !== 'orders') {
        state.unreadCount += 1;
        updateUnreadBadge();
      }
    }
    showLiveNotifCard(order);

    // Notification native du navigateur (si autorisée)
    if (
      state.notifEnabled &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        const payLabel = PAYMENT_LABELS[order.mode_paiement] || 'À la table';
        const n = new Notification(`Nouvelle commande #${order.numero_commande} · Table ${order.table_num}`, {
          body: `${formatFCFA(order.total_fcfa)} · ${payLabel}`,
          tag: `cmd-${order.id}`,
        });
        n.onclick = () => {
          window.focus();
          switchTab('orders');
          n.close();
        };
      } catch {
        // ignore in unsupported WebViews
      }
    }
  }

  function renderBrand() {
    applyTheme(state.restaurant);
    $('admin-brand-mark').textContent = getInitials(state.restaurant.nom);
    $('admin-brand-name').textContent = `${state.restaurant.nom} · Privé`;

    const badge = $('admin-sync-badge');
    const label = $('admin-sync-label');
    if (state.mode === 'supabase') {
      badge.style.background = '#DCFCE7';
      badge.style.color = '#15803D';
      label.textContent = 'En direct';
      $('btn-clear-orders').classList.add('hidden');
      $('btn-new-dish').disabled = false;
      $('admin-menu-notice').classList.add('hidden');
    } else {
      badge.style.background = '#FEF3C7';
      badge.style.color = '#92400E';
      label.textContent = 'Mode local';
      $('btn-clear-orders').classList.remove('hidden');
      $('btn-new-dish').disabled = true;
      const notice = $('admin-menu-notice');
      notice.classList.remove('hidden');
      notice.innerHTML =
        '<strong>Mode local :</strong> exécutez <code>supabase/setup_complet_petit_dakar.sql</code> puis <code>supabase/upgrade_dashboard_paiements.sql</code> dans Supabase → SQL Editor.';
    }
  }

  /* ---- Chargement & détection des nouvelles commandes ---- */
  async function loadOrders({ notifyNew = false } = {}) {
    let list = [];
    if (state.mode === 'supabase') {
      try {
        list = await fetchAdminOrders({ limit: 500 });
      } catch (err) {
        showToast(err.message);
        return;
      }
    } else {
      list = getOrders();
    }

    if (state.initialLoaded && notifyNew) {
      const newcomers = list.filter((o) => !state.knownOrderIds.has(o.id));
      newcomers.reverse().forEach((o) => triggerNewOrderNotification(o));
    }
    state.orders = list;
    state.knownOrderIds = new Set(list.map((o) => o.id));
    state.initialLoaded = true;

    renderDashboard();
    renderOrders();
  }

  /* ---- Calculs analytiques (Journée / Semaine / Mois / Tout) ---- */
  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  }

  function startOfWeek(d) {
    const day = d.getDay(); // 0=dimanche, 1=lundi
    const diff = day === 0 ? -6 : 1 - day;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + diff, 0, 0, 0, 0);
  }

  function startOfMonth(d) {
    return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
  }

  function filterOrdersByPeriod(orders, period) {
    const now = new Date();
    if (period === 'all') return orders;
    let cutoff = startOfDay(now);
    if (period === 'week') cutoff = startOfWeek(now);
    if (period === 'month') cutoff = startOfMonth(now);
    return orders.filter((o) => new Date(o.created_at) >= cutoff);
  }

  function computeSummary(orders) {
    const valid = orders.filter((o) => o.statut !== 'annulee');
    const cancelled = orders.length - valid.length;
    const revenue = valid.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);
    const avg = valid.length ? Math.round(revenue / valid.length) : 0;
    const paidOrders = valid.filter((o) => o.statut_paiement === 'paye');
    const paidRevenue = paidOrders.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);
    const pendingVerify = valid.filter(
      (o) => (o.mode_paiement === 'wave' || o.mode_paiement === 'orange_money') && o.statut_paiement !== 'paye'
    ).length;
    return {
      totalCount: orders.length,
      validCount: valid.length,
      cancelled,
      revenue,
      avg,
      paidRevenue,
      paidCount: paidOrders.length,
      pendingVerify,
      valid,
    };
  }

  function buildChartSeries(validOrders, period) {
    const now = new Date();
    if (period === 'day') {
      // Tranches de 2h de 6h à 23h
      const buckets = [
        { label: '06h–09h', start: 6, end: 9, rev: 0, count: 0 },
        { label: '09h–12h', start: 9, end: 12, rev: 0, count: 0 },
        { label: '12h–15h', start: 12, end: 15, rev: 0, count: 0 },
        { label: '15h–18h', start: 15, end: 18, rev: 0, count: 0 },
        { label: '18h–21h', start: 18, end: 21, rev: 0, count: 0 },
        { label: '21h–00h', start: 21, end: 24, rev: 0, count: 0 },
      ];
      validOrders.forEach((o) => {
        const h = new Date(o.created_at).getHours();
        const b = buckets.find((x) => h >= x.start && h < x.end) || buckets[0];
        b.rev += Number(o.total_fcfa) || 0;
        b.count += 1;
      });
      return { unit: 'Tranches horaires (aujourd’hui)', buckets };
    }
    if (period === 'week') {
      const ws = startOfWeek(now);
      const dayNames = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
      const buckets = dayNames.map((name, idx) => {
        const d = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + idx);
        return { label: name, key: d.toDateString(), rev: 0, count: 0 };
      });
      validOrders.forEach((o) => {
        const k = new Date(o.created_at).toDateString();
        const b = buckets.find((x) => x.key === k);
        if (b) {
          b.rev += Number(o.total_fcfa) || 0;
          b.count += 1;
        }
      });
      return { unit: 'Par jour (semaine en cours)', buckets };
    }
    if (period === 'month') {
      const ms = startOfMonth(now);
      const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      // Groupé par tranches de 5 jours pour rester très lisible sur mobile
      const buckets = [];
      for (let d = 1; d <= daysInMonth; d += 5) {
        const end = Math.min(daysInMonth, d + 4);
        buckets.push({ label: `${d}–${end}`, start: d, end, rev: 0, count: 0 });
      }
      validOrders.forEach((o) => {
        const dt = new Date(o.created_at);
        if (dt >= ms) {
          const dayNum = dt.getDate();
          const b = buckets.find((x) => dayNum >= x.start && dayNum <= x.end);
          if (b) {
            b.rev += Number(o.total_fcfa) || 0;
            b.count += 1;
          }
        }
      });
      return { unit: 'Par tranches de 5 jours (mois en cours)', buckets };
    }
    // 'all': 6 derniers mois
    const fmt = new Intl.DateTimeFormat('fr-FR', { month: 'short' });
    const buckets = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      buckets.push({
        label: fmt.format(d).replace('.', ''),
        y: d.getFullYear(),
        m: d.getMonth(),
        rev: 0,
        count: 0,
      });
    }
    validOrders.forEach((o) => {
      const dt = new Date(o.created_at);
      const b = buckets.find((x) => x.y === dt.getFullYear() && x.m === dt.getMonth());
      if (b) {
        b.rev += Number(o.total_fcfa) || 0;
        b.count += 1;
      }
    });
    return { unit: '6 derniers mois', buckets };
  }

  function renderDashboard() {
    if (!$('tab-dashboard')) return;
    const orders = state.orders;

    // 1. Cartes comparatives permanentes : Aujourd'hui / Semaine / Mois
    const daySum = computeSummary(filterOrdersByPeriod(orders, 'day'));
    const weekSum = computeSummary(filterOrdersByPeriod(orders, 'week'));
    const monthSum = computeSummary(filterOrdersByPeriod(orders, 'month'));

    const setCmp = (prefix, sum) => {
      $(`${prefix}-count`).textContent = `${sum.validCount} cmd`;
      $(`${prefix}-rev`).textContent = formatFCFA(sum.revenue);
      $(`${prefix}-sub`).textContent = `Panier moy. : ${formatFCFA(sum.avg)}`;
    };
    setCmp('cmp-day', daySum);
    setCmp('cmp-week', weekSum);
    setCmp('cmp-month', monthSum);

    document.querySelectorAll('[data-jump-period]').forEach((card) => {
      card.classList.toggle('active', card.dataset.jumpPeriod === state.dashPeriod);
    });
    document.querySelectorAll('#dash-period-chips [data-period]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.period === state.dashPeriod);
    });

    // 2. KPI de la période active
    const periodLabels = {
      day: `Journée du ${new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}`,
      week: 'Semaine en cours (du lundi au dimanche)',
      month: new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' }).format(new Date()),
      all: `Historique complet (${orders.length} commandes)`,
    };
    $('dash-period-sub').textContent = periodLabels[state.dashPeriod] || '';

    const periodOrders = filterOrdersByPeriod(orders, state.dashPeriod);
    const sum = computeSummary(periodOrders);

    $('dkpi-revenue').textContent = formatFCFA(sum.revenue);
    $('dkpi-revenue-sub').textContent = `${sum.validCount} commande${sum.validCount > 1 ? 's' : ''} validée${sum.validCount > 1 ? 's' : ''}`;
    $('dkpi-orders').textContent = String(sum.validCount);
    $('dkpi-orders-sub').textContent = `${sum.cancelled} annulée${sum.cancelled > 1 ? 's' : ''}`;
    $('dkpi-avg').textContent = formatFCFA(sum.avg);
    $('dkpi-avg-sub').textContent = sum.validCount ? 'Hors commandes annulées' : 'Aucune commande';
    $('dkpi-paid').textContent = formatFCFA(sum.paidRevenue);
    $('dkpi-paid-sub').textContent = `${sum.paidCount} payée${sum.paidCount > 1 ? 's' : ''} · ${sum.pendingVerify} mobile à vérifier`;

    // 3. Graphique en barres
    const { unit, buckets } = buildChartSeries(sum.valid, state.dashPeriod);
    $('chart-unit-label').textContent = unit;
    const maxRev = Math.max(1, ...buckets.map((b) => b.rev));
    $('dash-bar-chart').innerHTML = buckets
      .map((b) => {
        const pct = b.rev > 0 ? Math.max(8, Math.round((b.rev / maxRev) * 100)) : 2;
        return `
          <div class="bar-col" title="${escapeHtml(b.label)} : ${formatFCFA(b.rev)} (${b.count} cmd)">
            <div class="bar-val tabular">${b.rev > 0 ? (b.rev >= 1000 ? `${Math.round(b.rev / 1000)}k` : b.rev) : ''}</div>
            <div class="bar-track">
              <div class="bar-fill ${b.rev > 0 ? '' : 'is-zero'}" style="height:${pct}%"></div>
            </div>
            <div class="bar-label">${escapeHtml(b.label)}</div>
          </div>
        `;
      })
      .join('');

    // 4. Modes de paiement (Wave / Orange Money / À la table)
    const payStats = {
      wave: { label: 'Wave', rev: 0, count: 0, cls: 'wave' },
      orange_money: { label: 'Orange Money', rev: 0, count: 0, cls: 'om' },
      especes: { label: 'À la table (Espèces)', rev: 0, count: 0, cls: 'table' },
    };
    sum.valid.forEach((o) => {
      const k = payStats[o.mode_paiement] ? o.mode_paiement : 'especes';
      payStats[k].rev += Number(o.total_fcfa) || 0;
      payStats[k].count += 1;
    });
    const payBase = Math.max(1, sum.revenue);
    $('dash-pay-breakdown').innerHTML = Object.values(payStats)
      .map((p) => {
        const pct = Math.round((p.rev / payBase) * 100);
        return `
          <div class="breakdown-row">
            <div class="breakdown-meta">
              <span class="breakdown-name"><span class="pay-dot ${p.cls}"></span>${escapeHtml(p.label)} (${p.count})</span>
              <strong class="tabular">${formatFCFA(p.rev)} · ${pct}%</strong>
            </div>
            <div class="breakdown-track"><div class="breakdown-fill is-${p.cls}" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');

    // 5. Top 5 plats
    const dishMap = {};
    sum.valid.forEach((o) => {
      (o.items_json || []).forEach((it) => {
        const name = it.nom || 'Plat';
        if (!dishMap[name]) dishMap[name] = { name, qty: 0, rev: 0 };
        dishMap[name].qty += Number(it.quantite) || 0;
        dishMap[name].rev += Number(it.sous_total_fcfa) || 0;
      });
    });
    const topDishes = Object.values(dishMap)
      .sort((a, b) => b.qty - a.qty || b.rev - a.rev)
      .slice(0, 5);
    const maxQty = Math.max(1, ...topDishes.map((d) => d.qty));
    $('dash-top-dishes').innerHTML = topDishes.length
      ? topDishes
          .map(
            (d, i) => `
          <div class="breakdown-row">
            <div class="breakdown-meta">
              <span class="breakdown-name"><strong>#${i + 1}</strong> ${escapeHtml(d.name)}</span>
              <strong class="tabular">${d.qty}× · ${formatFCFA(d.rev)}</strong>
            </div>
            <div class="breakdown-track"><div class="breakdown-fill" style="width:${Math.round((d.qty / maxQty) * 100)}%"></div></div>
          </div>`
          )
          .join('')
      : `<p class="breakdown-empty">Aucune vente enregistrée sur cette période.</p>`;

    // 6. Tables les plus actives
    const tableMap = {};
    sum.valid.forEach((o) => {
      const k = o.table_num;
      if (!tableMap[k]) tableMap[k] = { table: k, count: 0, rev: 0 };
      tableMap[k].count += 1;
      tableMap[k].rev += Number(o.total_fcfa) || 0;
    });
    const topTables = Object.values(tableMap)
      .sort((a, b) => b.rev - a.rev || b.count - a.count)
      .slice(0, 5);
    const maxTableRev = Math.max(1, ...topTables.map((t) => t.rev));
    $('dash-top-tables').innerHTML = topTables.length
      ? topTables
          .map(
            (t) => `
          <div class="breakdown-row">
            <div class="breakdown-meta">
              <span class="breakdown-name"><strong>Table ${t.table}</strong> (${t.count} cmd)</span>
              <strong class="tabular">${formatFCFA(t.rev)}</strong>
            </div>
            <div class="breakdown-track"><div class="breakdown-fill" style="width:${Math.round((t.rev / maxTableRev) * 100)}%"></div></div>
          </div>`
          )
          .join('')
      : `<p class="breakdown-empty">Aucune table active sur cette période.</p>`;

    // 7. Répartition des statuts
    const stCounts = {
      en_attente: { label: 'En attente', count: 0, cls: 'pending' },
      en_preparation: { label: 'En préparation', count: 0, cls: 'prep' },
      prete: { label: 'Prête', count: 0, cls: 'ready' },
      servie: { label: 'Servie', count: 0, cls: 'served' },
      annulee: { label: 'Annulée', count: 0, cls: 'cancel' },
    };
    periodOrders.forEach((o) => {
      if (stCounts[o.statut]) stCounts[o.statut].count += 1;
    });
    const stTotal = Math.max(1, periodOrders.length);
    $('dash-status-breakdown').innerHTML = Object.values(stCounts)
      .map((s) => {
        const pct = Math.round((s.count / stTotal) * 100);
        return `
          <div class="breakdown-row">
            <div class="breakdown-meta">
              <span class="breakdown-name">${escapeHtml(s.label)}</span>
              <strong class="tabular">${s.count} (${pct}%)</strong>
            </div>
            <div class="breakdown-track"><div class="breakdown-fill is-st-${s.cls}" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');
  }

  function exportOrdersCsv() {
    const rows = filterOrdersByPeriod(state.orders, state.dashPeriod);
    if (!rows.length) {
      showToast('Aucune commande à exporter sur cette période.');
      return;
    }
    const headers = [
      'Numero',
      'Date',
      'Table',
      'Statut',
      'Mode_Paiement',
      'Statut_Paiement',
      'Ref_Paiement',
      'ID_Transaction',
      'Total_FCFA',
      'Articles',
      'Note',
    ];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [
      headers.join(';'),
      ...rows.map((o) =>
        [
          o.numero_commande,
          o.created_at,
          o.table_num,
          o.statut,
          PAYMENT_LABELS[o.mode_paiement] || o.mode_paiement,
          PAYMENT_STATUS_LABELS[o.statut_paiement] || o.statut_paiement,
          o.reference_paiement || '',
          o.transaction_ref || '',
          o.total_fcfa,
          (o.items_json || []).map((i) => `${i.quantite}x ${i.nom}`).join(' | '),
          o.clean_note || '',
        ]
          .map(esc)
          .join(';')
      ),
    ].join('\n');

    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `commandes-petit-dakar-${state.dashPeriod}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
    showToast('Export CSV téléchargé');
  }

  /* ---- Onglet Commandes ---- */
  function renderStatusChips(orders) {
    const counts = {
      all: orders.length,
      en_attente: orders.filter((o) => o.statut === 'en_attente').length,
      en_preparation: orders.filter((o) => o.statut === 'en_preparation').length,
      prete: orders.filter((o) => o.statut === 'prete').length,
      servie: orders.filter((o) => o.statut === 'servie').length,
    };

    $('admin-status-chips').innerHTML = Object.entries(counts)
      .map(
        ([key, count]) =>
          `<button type="button" class="cat-chip ${state.statusFilter === key ? 'active' : ''}" data-filter="${key}">${STATUS_META[key].label} (${count})</button>`
      )
      .join('');

    $('admin-status-chips').querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statusFilter = btn.dataset.filter;
        renderOrders();
      });
    });

    const payChipsEl = $('admin-pay-chips');
    if (payChipsEl) {
      const waveCount = orders.filter((o) => o.mode_paiement === 'wave').length;
      const omCount = orders.filter((o) => o.mode_paiement === 'orange_money').length;
      const tblCount = orders.filter((o) => o.mode_paiement === 'especes').length;
      const verifyCount = orders.filter(
        (o) => (o.mode_paiement === 'wave' || o.mode_paiement === 'orange_money') && o.statut_paiement !== 'paye' && o.statut !== 'annulee'
      ).length;

      const payItems = [
        { k: 'all', label: `Tous paiements (${orders.length})` },
        { k: 'unpaid_mobile', label: `Mobile à vérifier (${verifyCount})` },
        { k: 'wave', label: `Wave (${waveCount})` },
        { k: 'orange_money', label: `Orange Money (${omCount})` },
        { k: 'especes', label: `À la table (${tblCount})` },
      ];
      payChipsEl.innerHTML = payItems
        .map(
          (item) =>
            `<button type="button" class="pay-filter-chip ${state.payFilter === item.k ? 'active' : ''}" data-pay-filter="${item.k}">${item.label}</button>`
        )
        .join('');
      payChipsEl.querySelectorAll('[data-pay-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.payFilter = btn.dataset.payFilter;
          renderOrders();
        });
      });
    }
  }

  function renderOrders() {
    const orders = state.orders;
    const pending = orders.filter((o) => o.statut === 'en_attente').length;
    const prep = orders.filter((o) => o.statut === 'en_preparation').length;
    const revenue = orders
      .filter((o) => o.statut !== 'annulee')
      .reduce((sum, o) => sum + (Number(o.total_fcfa) || 0), 0);

    $('kpi-total-orders').textContent = String(orders.length);
    $('kpi-pending').textContent = String(pending);
    $('kpi-prep').textContent = String(prep);
    $('kpi-revenue').textContent = formatFCFA(revenue);

    renderStatusChips(orders);

    const visible = orders.filter((o) => {
      if (state.statusFilter !== 'all' && o.statut !== state.statusFilter) return false;
      if (state.payFilter === 'unpaid_mobile') {
        return (o.mode_paiement === 'wave' || o.mode_paiement === 'orange_money') && o.statut_paiement !== 'paye' && o.statut !== 'annulee';
      }
      if (state.payFilter !== 'all' && o.mode_paiement !== state.payFilter) return false;
      return true;
    });

    const grid = $('orders-grid');
    if (visible.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">
        <p style="margin:0 0 6px;font-weight:700;color:var(--ink);">Aucune commande à afficher</p>
        <p style="margin:0;font-size:13px;">Les commandes envoyées depuis les QR Codes apparaîtront ici automatiquement.</p>
      </div>`;
      return;
    }

    grid.innerHTML = visible
      .map((order) => {
        const meta = STATUS_META[order.statut] || { label: order.statut };
        const itemsHtml = (order.items_json || [])
          .map(
            (i) =>
              `<li><span><strong>${i.quantite}×</strong> ${escapeHtml(i.nom)}</span><span class="tabular">${formatFCFA(i.sous_total_fcfa)}</span></li>`
          )
          .join('');
        const waUrl = buildWhatsAppUrl(order, state.restaurant);
        const isPaid = order.statut_paiement === 'paye';
        const payLabel = PAYMENT_LABELS[order.mode_paiement] || 'À la table';
        const payStatusText = isPaid
          ? 'Payé ✓'
          : order.mode_paiement === 'especes'
          ? 'À encaisser'
          : 'À vérifier';

        return `
          <article class="order-card ${order.statut === 'en_attente' ? 'is-new' : ''}">
            <div class="order-top">
              <div>
                <div class="order-id tabular">Commande #${order.numero_commande} · Table ${order.table_num}</div>
                <div class="order-meta">${formatDateShort(order.created_at)} à ${formatTime(order.created_at)}</div>
              </div>
              <span class="status-pill status-${order.statut}">${meta.label}</span>
            </div>

            <div class="order-pay-row">
              <span class="pay-badge is-${order.mode_paiement}">${escapeHtml(payLabel)}</span>
              <span class="pay-status-badge ${isPaid ? 'is-paid' : 'is-pending'}">${payStatusText}</span>
              ${order.reference_paiement ? `<code class="order-pay-ref">${escapeHtml(order.reference_paiement)}</code>` : ''}
            </div>
            ${order.transaction_ref ? `<div class="order-tx-line">ID Transaction : <strong>${escapeHtml(order.transaction_ref)}</strong></div>` : ''}

            <ul class="order-items">${itemsHtml}</ul>

            ${order.clean_note ? `<p class="order-note">Note : ${escapeHtml(order.clean_note)}</p>` : ''}

            <div class="order-total">
              <span>Total</span>
              <span class="tabular">${formatFCFA(order.total_fcfa)}</span>
            </div>

            <div class="order-actions">
              ${
                !isPaid && order.statut !== 'annulee'
                  ? `<button type="button" class="btn-status pay-ok" data-mark-paid="${order.id}">Marquer payé</button>`
                  : ''
              }
              ${
                meta.next
                  ? `<button type="button" class="btn-status primary" data-next="${order.id}" data-status="${meta.next}">${meta.nextLabel}</button>`
                  : ''
              }
              <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn-status" style="text-align:center;">WhatsApp</a>
              ${
                order.statut !== 'annulee' && order.statut !== 'servie'
                  ? `<button type="button" class="btn-status danger" data-cancel="${order.id}" title="Annuler">Annuler</button>`
                  : state.mode === 'supabase'
                  ? `<button type="button" class="btn-status danger" data-del-order="${order.id}" title="Supprimer">×</button>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-mark-paid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const order = state.orders.find((o) => o.id === btn.dataset.markPaid);
        if (!order) return;
        try {
          if (state.mode === 'supabase') {
            await updateOrderPaymentRemote(order.id, { statut_paiement: 'paye' }, order);
          } else {
            updateOrderPaymentLocal(order.id, { statut_paiement: 'paye' });
          }
          showToast(`Commande #${order.numero_commande} marquée payée !`);
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-next]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          if (state.mode === 'supabase') {
            await updateOrderStatusRemote(btn.dataset.next, btn.dataset.status);
          } else {
            updateOrderStatus(btn.dataset.next, btn.dataset.status);
          }
          showToast(`Statut : ${STATUS_META[btn.dataset.status].label}`);
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-cancel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          if (state.mode === 'supabase') {
            await updateOrderStatusRemote(btn.dataset.cancel, 'annulee');
          } else {
            updateOrderStatus(btn.dataset.cancel, 'annulee');
          }
          showToast('Commande annulée');
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-del-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await deleteOrderRemote(btn.dataset.delOrder);
          showToast('Commande supprimée');
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  /* ---- Plats, Prix & Disponibilité ---- */
  function renderMenuManager() {
    const plats = getPlats();
    const catById = Object.fromEntries(getCategories().map((c) => [c.id, c.nom]));

    $('admin-menu-list').innerHTML = plats
      .map(
        (p) => `
        <div class="dish-admin-row" style="flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:12px;min-width:200px;flex:1;">
            <img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.nom)}" class="dish-admin-thumb" />
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:14px;">${escapeHtml(p.nom)}</div>
              <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(catById[p.categorie_id] || '')}</div>
              <div class="tabular" style="font-size:12.5px;color:var(--ink-secondary);font-weight:600;">${
                p.variantes
                  ? p.variantes.map((v) => `${v.label}: ${formatFCFA(v.prix_fcfa)}`).join(' · ')
                  : formatFCFA(p.prix_fcfa)
              }</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            ${
              state.mode === 'supabase'
                ? `<button type="button" class="qr-card-btn" data-edit-plat="${p.id}">Modifier</button>
                   <button type="button" class="qr-card-btn" style="color:#991B1B;border-color:#FECACA;" data-del-plat="${p.id}">Supprimer</button>`
                : ''
            }
            <label class="toggle">
              <span>${p.disponible ? 'Dispo' : 'Épuisé'}</span>
              <input type="checkbox" ${p.disponible ? 'checked' : ''} data-toggle-plat="${p.id}" />
            </label>
          </div>
        </div>
      `
      )
      .join('');

    $('admin-menu-list').querySelectorAll('[data-toggle-plat]').forEach((chk) => {
      chk.addEventListener('change', async () => {
        try {
          if (state.mode === 'supabase') {
            await updatePlatRemote(chk.dataset.togglePlat, { disponible: chk.checked });
          } else {
            setPlatDisponible(chk.dataset.togglePlat, chk.checked);
          }
          showToast(chk.checked ? 'Plat remis en vente' : 'Plat marqué épuisé');
          renderMenuManager();
        } catch (err) {
          chk.checked = !chk.checked;
          showToast(err.message);
        }
      });
    });

    $('admin-menu-list').querySelectorAll('[data-edit-plat]').forEach((btn) => {
      btn.addEventListener('click', () => openDishModal(btn.dataset.editPlat));
    });

    $('admin-menu-list').querySelectorAll('[data-del-plat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const plat = getPlats().find((p) => p.id === btn.dataset.delPlat);
        if (!plat) return;
        if (!window.confirm(`Supprimer « ${plat.nom} » du menu ?`)) return;
        try {
          await deletePlatRemote(plat.id);
          showToast('Plat supprimé');
          renderMenuManager();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function openDishModal(platId = null) {
    const categories = getCategories();
    $('dish-cat').innerHTML = categories
      .map((c) => `<option value="${c.id}">${escapeHtml(c.nom)}</option>`)
      .join('');

    $('dish-photo-file').value = '';
    if (platId) {
      const p = getPlats().find((x) => x.id === platId);
      if (!p) return;
      $('dish-modal-title').textContent = 'Modifier le plat';
      $('dish-id').value = p.id;
      $('dish-nom').value = p.nom;
      $('dish-cat').value = p.categorie_id;
      $('dish-prix').value = p.prix_fcfa;
      $('dish-desc').value = p.description || '';
      $('dish-badge').value = p.badge || '';
      $('dish-photo-url').value = p.photo_url || '';
      $('dish-disponible').checked = p.disponible !== false;
      $('dish-side').checked = Boolean(p.accompagnementOffert);
    } else {
      $('dish-modal-title').textContent = 'Ajouter un plat';
      $('dish-id').value = '';
      $('dish-nom').value = '';
      $('dish-prix').value = '2000';
      $('dish-desc').value = '';
      $('dish-badge').value = '';
      $('dish-photo-url').value = '/assets/images/tchep.jpg';
      $('dish-disponible').checked = true;
      $('dish-side').checked = false;
    }
    $('dish-modal').classList.add('open');
  }

  function closeDishModal() {
    $('dish-modal').classList.remove('open');
  }

  async function saveDishFromModal(e) {
    e.preventDefault();
    const saveBtn = $('btn-save-dish');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Enregistrement…';
    try {
      let photoUrl = $('dish-photo-url').value.trim() || '/assets/images/tchep.jpg';
      const file = $('dish-photo-file').files?.[0];
      if (file) {
        saveBtn.textContent = 'Upload photo…';
        photoUrl = await uploadDishPhoto(file);
      }

      const payload = {
        nom: $('dish-nom').value,
        categorie_id: $('dish-cat').value,
        prix_fcfa: Number($('dish-prix').value) || 0,
        description: $('dish-desc').value,
        badge: $('dish-badge').value,
        photo_url: photoUrl,
        disponible: $('dish-disponible').checked,
        accompagnementOffert: $('dish-side').checked,
      };

      const existingId = $('dish-id').value;
      if (existingId) {
        await updatePlatRemote(existingId, payload);
        showToast('Plat mis à jour sur Supabase !');
      } else {
        await createPlatRemote(payload);
        showToast('Nouveau plat ajouté au menu !');
      }
      closeDishModal();
      renderMenuManager();
    } catch (err) {
      showToast(err.message);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Enregistrer le plat';
    }
  }

  /* ---- QR Codes imprimables ---- */
  function renderQrCodes() {
    if (!window.QR) return;
    const slug = slugify(state.restaurant.nom);
    const initials = getInitials(state.restaurant.nom);
    const base = (state.qr.baseUrl || window.location.origin).trim().replace(/\/+$/, '');
    const from = Math.max(1, Math.min(200, Math.min(state.qr.start, state.qr.end)));
    const to = Math.max(1, Math.min(200, Math.max(state.qr.start, state.qr.end)));
    const perPage = state.qr.layout === '2x2' ? 4 : 6;
    const ecLevel = state.qr.ecHigh ? 'H' : 'M';
    const tables = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const totalPages = Math.ceil(tables.length / perPage);

    const alertEl = $('qr-domain-alert');
    if (alertEl) {
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base);
      alertEl.classList.remove('hidden');
      if (isLocal) {
        alertEl.classList.remove('is-ok');
        alertEl.innerHTML =
          '<strong>Attention :</strong> URL locale. Saisissez votre URL publique Vercel (<code>https://menu-qr-app-jxw8.vercel.app</code>) avant d’imprimer.';
      } else {
        alertEl.classList.add('is-ok');
        alertEl.innerHTML =
          `<strong>QR Codes actifs :</strong> chaque scan ouvre directement <code>${escapeHtml(base)}/?table=N</code> (WhatsApp <strong>${escapeHtml(state.restaurant.whatsapp)}</strong>).`;
      }
    }

    $('qr-summary').textContent = `${tables.length} ${tables.length > 1 ? 'tables' : 'table'} · ${totalPages} ${totalPages > 1 ? 'pages A4' : 'page A4'} · Correction ${ecLevel}`;

    const container = $('qr-pages-container');
    container.innerHTML = '';
    const cache = {};

    for (let p = 0; p < totalPages; p++) {
      const chunk = tables.slice(p * perPage, (p + 1) * perPage);
      const wrapper = document.createElement('div');
      wrapper.className = 'qr-page-wrapper';
      wrapper.innerHTML = `<div class="qr-page-label print-hidden"><span>Page ${p + 1} sur ${totalPages} — Format A4 (${state.qr.layout === '2x2' ? '4 cartes' : '6 cartes'})</span><span>Tables ${chunk[0]} à ${chunk[chunk.length - 1]}</span></div>`;

      const sheet = document.createElement('div');
      sheet.className = `qr-sheet ${state.qr.cutGuides ? 'cut-guides' : ''}`;
      sheet.dataset.layout = state.qr.layout;

      for (const tableNum of chunk) {
        const menuUrl = `${base}/?table=${tableNum}`;
        let svgMarkup = '';
        let versionTag = '';
        try {
          const qr = window.QR.encodeBytes(menuUrl, ecLevel);
          svgMarkup = window.QR.toSvgString(qr, {
            id: `admin-t${tableNum}`,
            quiet: 4,
            fgColor: '#141210',
            bgColor: '#FFFFFF',
            label: `QR Code ${state.restaurant.nom} Table ${tableNum}`,
          });
          versionTag = `v${qr.version} · ${ecLevel}`;
          cache[tableNum] = { svg: svgMarkup, url: menuUrl };
        } catch (err) {
          svgMarkup = `<p style="font-size:12px;color:#B91C1C;padding:8px;">${escapeHtml(err.message)}</p>`;
        }

        const card = document.createElement('article');
        card.className = 'qr-card';
        card.style.borderColor = state.restaurant.couleur;
        card.innerHTML = `
          <div class="qr-card-head">
            <div class="qr-card-monogram" style="background:#141210;color:${state.restaurant.couleur}">${escapeHtml(initials)}</div>
            <h3 class="qr-card-name">${escapeHtml(state.restaurant.nom)}</h3>
          </div>
          <div class="qr-svg-box">${svgMarkup}</div>
          <div>
            <div class="qr-table-pill" style="background:#141210;color:${state.restaurant.couleur}">Table ${tableNum}</div>
            <p class="qr-card-hint">Scannez pour voir le menu &amp; commander</p>
            ${state.qr.showUrl ? `<p class="qr-card-url">${escapeHtml(menuUrl)}</p>` : ''}
          </div>
          <div class="qr-card-actions print-hidden">
            <a href="${escapeHtml(menuUrl)}" target="_blank" rel="noopener noreferrer" class="qr-card-btn">Tester</a>
            <button type="button" class="qr-card-btn" data-qr-dl="${tableNum}">SVG</button>
            <button type="button" class="qr-card-btn" data-qr-copy="${tableNum}">Copier lien</button>
            <span class="qr-version-tag tabular">${versionTag}</span>
          </div>
        `;
        sheet.appendChild(card);
      }

      wrapper.appendChild(sheet);
      container.appendChild(wrapper);
    }

    container.querySelectorAll('[data-qr-dl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = cache[Number(btn.dataset.qrDl)];
        if (item) {
          downloadSvg(item.svg, `qr-${slug}-table-${btn.dataset.qrDl}.svg`);
          showToast(`SVG Table ${btn.dataset.qrDl} téléchargé`);
        }
      });
    });

    container.querySelectorAll('[data-qr-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const item = cache[Number(btn.dataset.qrCopy)];
        if (!item) return;
        try {
          await navigator.clipboard.writeText(item.url);
          showToast(`Lien Table ${btn.dataset.qrCopy} copié`);
        } catch {
          showToast(item.url);
        }
      });
    });
  }

  function fillSettingsForm() {
    const r = state.restaurant;
    $('set-nom').value = r.nom || '';
    $('set-sous-titre').value = r.sousTitre || '';
    $('set-horaires').value = r.horaires || '';
    $('set-whatsapp').value = r.whatsapp || '+2250172134141';
    $('set-telephone').value = r.telephone || '07 00 99 18 38';
    $('set-couleur').value = r.couleur || '#C48A18';
    $('set-nb-tables').value = r.nb_tables || 20;
    $('set-wave-actif').checked = r.wave_actif !== false;
    $('set-wave-numero').value = r.wave_numero || '';
    $('set-wave-lien').value = r.wave_lien_marchand || '';
    $('set-om-actif').checked = r.om_actif !== false;
    $('set-om-numero').value = r.om_numero || '';
    $('set-om-ussd').value = r.om_code_ussd || '';
  }

  function fillQrControls() {
    $('qr-base-url').value = state.qr.baseUrl;
    $('qr-start').value = String(state.qr.start);
    $('qr-end').value = String(state.qr.end);
    $('qr-layout').value = state.qr.layout;
    $('qr-cut-guides').checked = state.qr.cutGuides;
    $('qr-show-url').checked = state.qr.showUrl;
    $('qr-ec-high').checked = state.qr.ecHigh;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.classList.toggle('active', btn.dataset.tab === tab)
    );
    $('tab-dashboard').classList.toggle('hidden', tab !== 'dashboard');
    $('tab-orders').classList.toggle('hidden', tab !== 'orders');
    $('tab-menu').classList.toggle('hidden', tab !== 'menu');
    $('tab-qr').classList.toggle('hidden', tab !== 'qr');
    $('tab-settings').classList.toggle('hidden', tab !== 'settings');
    if (tab === 'orders') {
      state.unreadCount = 0;
      updateUnreadBadge();
    }
    if (tab === 'dashboard') renderDashboard();
    if (tab === 'qr') renderQrCodes();
  }

  function bindDashboardEvents() {
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.addEventListener('click', () => switchTab(btn.dataset.tab))
    );

    // Périodes du tableau de bord
    document.querySelectorAll('#dash-period-chips [data-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.dashPeriod = btn.dataset.period;
        renderDashboard();
      });
    });
    document.querySelectorAll('[data-jump-period]').forEach((card) => {
      card.addEventListener('click', () => {
        state.dashPeriod = card.dataset.jumpPeriod;
        renderDashboard();
      });
    });
    $('btn-export-csv').addEventListener('click', exportOrdersCsv);
    $('btn-dash-refresh').addEventListener('click', () => loadOrders());

    // Toggle notifications + permission Notification API
    $('btn-notif-toggle').addEventListener('click', async () => {
      state.notifEnabled = !state.notifEnabled;
      try { localStorage.setItem(NOTIF_MUTE_KEY, state.notifEnabled ? '1' : '0'); } catch { /* ignore */ }
      updateNotifButtonUi();
      if (state.notifEnabled) {
        unlockAudio();
        if ('Notification' in window && Notification.permission === 'default') {
          try { await Notification.requestPermission(); } catch { /* ignore */ }
        }
        playOrderChime();
        showToast('Alertes sonores activées');
      } else {
        showToast('Alertes sonores coupées');
      }
    });

    $('btn-test-notif').addEventListener('click', async () => {
      unlockAudio();
      if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch { /* ignore */ }
      }
      triggerNewOrderNotification(
        {
          id: 'test-notif',
          numero_commande: 999,
          table_num: 5,
          total_fcfa: 8500,
          mode_paiement: 'wave',
        },
        { isTest: true }
      );
    });

    $('btn-refresh-orders').addEventListener('click', () => loadOrders());
    $('btn-clear-orders').addEventListener('click', () => {
      if (state.mode === 'supabase') return;
      clearOrders();
      showToast('Historique local effacé');
      loadOrders();
    });

    $('btn-new-dish').addEventListener('click', () => openDishModal(null));
    $('dish-form').addEventListener('submit', saveDishFromModal);
    document.querySelectorAll('[data-close="dish-modal"]').forEach((b) =>
      b.addEventListener('click', closeDishModal)
    );
    $('dish-modal').addEventListener('click', (e) => {
      if (e.target === $('dish-modal')) closeDishModal();
    });

    $('qr-base-url').addEventListener('input', (e) => { state.qr.baseUrl = e.target.value; renderQrCodes(); });
    $('qr-start').addEventListener('input', (e) => { state.qr.start = Number(e.target.value) || 1; renderQrCodes(); });
    $('qr-end').addEventListener('input', (e) => { state.qr.end = Number(e.target.value) || 20; renderQrCodes(); });
    $('qr-layout').addEventListener('change', (e) => { state.qr.layout = e.target.value; renderQrCodes(); });
    $('qr-cut-guides').addEventListener('change', (e) => { state.qr.cutGuides = e.target.checked; renderQrCodes(); });
    $('qr-show-url').addEventListener('change', (e) => { state.qr.showUrl = e.target.checked; renderQrCodes(); });
    $('qr-ec-high').addEventListener('change', (e) => { state.qr.ecHigh = e.target.checked; renderQrCodes(); });
    $('btn-qr-print').addEventListener('click', () => window.print());

    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const patch = {
        nom: $('set-nom').value.trim(),
        sousTitre: $('set-sous-titre').value.trim(),
        horaires: $('set-horaires').value.trim(),
        whatsapp: $('set-whatsapp').value.trim(),
        telephone: $('set-telephone').value.trim(),
        couleur: $('set-couleur').value,
        nb_tables: Math.max(1, Math.min(200, Number($('set-nb-tables').value) || 20)),
        wave_actif: $('set-wave-actif').checked,
        wave_numero: $('set-wave-numero').value.trim(),
        wave_lien_marchand: $('set-wave-lien').value.trim(),
        om_actif: $('set-om-actif').checked,
        om_numero: $('set-om-numero').value.trim(),
        om_code_ussd: $('set-om-ussd').value.trim(),
      };
      try {
        if (state.mode === 'supabase') {
          state.restaurant = await saveRestaurantRemote(patch);
        } else {
          state.restaurant = saveRestaurant(patch);
        }
        state.qr.end = Math.min(state.restaurant.nb_tables, state.qr.end);
        renderBrand();
        fillQrControls();
        if (state.activeTab === 'qr') renderQrCodes();
        showToast('Paramètres & paiements enregistrés !');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btn-lock-admin').addEventListener('click', async () => {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      if (state.stopRealtime) {
        state.stopRealtime();
        state.stopRealtime = null;
      }
      if (state.mode === 'supabase') await signOut();
      try { sessionStorage.removeItem(LOCAL_AUTH_KEY); } catch { /* ignore */ }
      $('admin-protected').classList.add('hidden');
      $('admin-lock').classList.remove('hidden');
    });

    subscribe(({ key }) => {
      if (key === KEYS.orders) loadOrders({ notifyNew: true });
      else if (key === KEYS.restaurant && state.mode === 'local') {
        state.restaurant = getRestaurant();
        renderBrand();
        fillSettingsForm();
      } else if (key === KEYS.availability && state.mode === 'local') {
        renderMenuManager();
      }
    });

    // Débloque AudioContext dès le premier clic
    document.addEventListener('pointerdown', unlockAudio, { once: true });
  }

  function unlockDashboard() {
    $('admin-lock').classList.add('hidden');
    $('admin-protected').classList.remove('hidden');
    state.restaurant = getRestaurant();
    renderBrand();
    updateNotifButtonUi();
    updateUnreadBadge();
    renderMenuManager();
    fillSettingsForm();
    fillQrControls();
    if (!dashboardBooted) {
      dashboardBooted = true;
      bindDashboardEvents();
    }
    loadOrders({ notifyNew: false });

    if (state.mode === 'supabase') {
      if (!state.pollTimer) {
        state.pollTimer = setInterval(() => loadOrders({ notifyNew: true }), 8000);
      }
      if (!state.stopRealtime) {
        state.stopRealtime = subscribeOrdersRealtime(
          (newOrder) => {
            if (!state.knownOrderIds.has(newOrder.id)) {
              state.knownOrderIds.add(newOrder.id);
              state.orders.unshift(newOrder);
              triggerNewOrderNotification(newOrder);
              renderDashboard();
              renderOrders();
            }
          },
          () => loadOrders({ notifyNew: false })
        );
      }
    }
  }

  async function hashPin(pin) {
    const data = new TextEncoder().encode(`mqr-pdv-${String(pin).trim()}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function showLockError(elId, msg) {
    const el = $(elId);
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  async function init() {
    seedDemoOrderIfEmpty();
    const ready = await loadRemoteMenu();
    state.mode = ready ? 'supabase' : 'local';

    const banner = $('lock-status-banner');
    const sbForm = $('sb-login-form');
    const pinForm = $('pin-fallback-form');

    if (ready) {
      sbForm.classList.remove('hidden');
      pinForm.classList.add('hidden');
      banner.classList.remove('hidden');
      banner.classList.add('is-ok');
      banner.innerHTML = '<strong>Supabase connecté :</strong> connectez-vous avec votre compte administrateur.';

      if (getSession()) {
        const ok = await checkAdminAccess();
        if (ok) {
          unlockDashboard();
          return;
        }
      }

      sbForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        $('lock-error').classList.add('hidden');
        const btn = $('lock-submit');
        btn.disabled = true;
        btn.textContent = 'Connexion…';
        try {
          await signIn($('login-email').value, $('login-password').value);
          const allowed = await checkAdminAccess();
          if (!allowed) {
            await signOut();
            throw new Error('Ce compte n’est pas autorisé sur Petit Dakar - Vridi (ajoutez-le dans restaurant_admins).');
          }
          unlockDashboard();
        } catch (err) {
          showLockError('lock-error', err.message);
        } finally {
          btn.disabled = false;
          btn.textContent = 'Se connecter';
        }
      });
    } else {
      sbForm.classList.add('hidden');
      pinForm.classList.remove('hidden');
      banner.classList.remove('hidden', 'is-ok');
      banner.innerHTML =
        '<strong>Dernière étape :</strong> exécutez <code>supabase/setup_complet_petit_dakar.sql</code> dans Supabase → SQL Editor pour activer les comptes Email/Mot de passe et la synchro temps réel.';

      if (sessionStorage.getItem(LOCAL_AUTH_KEY) === 'ok') {
        unlockDashboard();
        return;
      }

      pinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        $('pin-error').classList.add('hidden');
        const entered = $('lock-pin').value.trim();
        const activeHash = localStorage.getItem(PIN_HASH_KEY) || window.APP_CONFIG.adminAuthHash;
        if ((await hashPin(entered)) === activeHash) {
          sessionStorage.setItem(LOCAL_AUTH_KEY, 'ok');
          unlockDashboard();
        } else {
          $('lock-pin').value = '';
          showLockError('pin-error', 'Code incorrect.');
        }
      });
    }
  }

  init();
})();
