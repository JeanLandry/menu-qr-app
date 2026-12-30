/* ============================================================================
   Tableau de bord /admin — Petit Dakar - Vridi
   - Véritable tableau de bord analytique (Journée / Semaine / Mois / Tout)
   - Notifications temps réel (Supabase Realtime WebSocket + polling + son
     Web Audio + bannière flottante + Notification API + badge onglet)
   - CRUD Plats & Prix + upload photo Storage, QR Codes imprimables & Paramètres
   ============================================================================ */

(() => {
  const {
    KEYS,
    loadRemoteMenu,
    formatFCFA,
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
    updateOrderStatus,
    updateOrderStatusRemote,
    deleteOrderRemote,
    clearOrders,
    buildWhatsAppUrl,
    getReservations,
    fetchAdminReservations,
    updateReservationStatus,
    updateReservationStatusRemote,
    deleteReservationRemote,
    buildReservationWhatsAppUrl,
    subscribeOrdersRealtime,
    subscribe,
  } = window.AppStore;

  const STATUS_META = {
    all: { label: 'Toutes' },
    en_attente: { label: 'En attente', next: 'prete', nextLabel: 'Nourriture prête' },
    en_preparation: { label: 'En préparation', next: 'prete', nextLabel: 'Nourriture prête' },
    prete: { label: 'Prête' },
    pret: { label: 'Prête' },
    servie: { label: 'Servie' },
    annulee: { label: 'Annulée' },
  };

  const RES_STATUS_META = {
    all: { label: 'Toutes' },
    en_attente: { label: 'En attente' },
    confirmee: { label: 'Confirmée' },
    refusee: { label: 'Refusée' },
    terminee: { label: 'Terminée' },
  };

  const LOCAL_AUTH_KEY = 'mqr_pdv_admin_auth_v1';
  const PIN_HASH_KEY = 'mqr_pdv_admin_pin_hash_v1';
  const DELETE_PIN_HASH_KEY = 'mqr_pdv_delete_pin_hash_v1';
  const DELETE_AUDIT_KEY = 'mqr_pdv_delete_audit_v1';
  const NOTIF_MUTE_KEY = 'mqr_pdv_admin_notif_on_v1';
  const DAILY_GOAL_KEY = 'mqr_pdv_daily_goal_fcfa_v1';
  const BASE_TITLE = 'Espace privé /admin — Petit Dakar - Vridi';

  const pinGate = {
    pendingAction: null,
    attempts: 0,
    lockedUntil: 0,
  };

  const state = {
    mode: 'local', // 'supabase' | 'local'
    resMode: 'local', // 'supabase' | 'local'
    restaurant: getRestaurant(),
    orders: [],
    reservations: [],
    activeTab: 'dashboard',
    dashPeriod: 'day', // 'day' | 'week' | 'month' | 'all'
    dailyGoal: Math.max(10000, Number(localStorage.getItem(DAILY_GOAL_KEY)) || 150000),
    statusFilter: 'all',
    resFilter: 'all',
    menuSearch: '',
    menuCat: 'all',
    menuUnavailOnly: false,
    lastZReportText: '',
    knownOrderIds: new Set(),
    knownResIds: new Set(),
    initialLoaded: false,
    resInitialLoaded: false,
    unreadCount: 0,
    resUnreadCount: 0,
    notifEnabled: localStorage.getItem(NOTIF_MUTE_KEY) !== '0',
    pollTimer: null,
    stopRealtime: null,
    qr: {
      baseUrl: /^https?:\/\/(localhost|127\.0\.0\.1|menu-qr-app-jxw8\.vercel\.app)(:|\/|$)/i.test(window.location.origin)
        ? ((getRestaurant().publicUrl && !/menu-qr-app-jxw8\.vercel\.app/i.test(getRestaurant().publicUrl))
            ? getRestaurant().publicUrl
            : 'https://www.petitdakar.app')
        : window.location.origin,
      cardType: 'tables', // 'tables' | 'flyer'
      photo: 'trio',      // 'trio' | '/assets/images/...' | 'none'
      start: 1,
      end: Math.min(20, Number(getRestaurant().nb_tables) || 20),
      layout: '2x2',
      cutGuides: true,
      centerLogo: true,
      showUrl: false,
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
      const notes = [880, 1174.66, 1318.5];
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

  function pickFrenchVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const frVoices = voices.filter((v) => String(v.lang || '').toLowerCase().startsWith('fr'));
    if (!frVoices.length) return null;
    // Préfère une voix française naturelle (Microsoft Denise/Henri, Google français, etc.)
    return (
      frVoices.find((v) => /natural|online|google|denise|henri|hortense|julie|thomas|amelie/i.test(v.name)) ||
      frVoices.find((v) => String(v.lang || '').toLowerCase() === 'fr-fr') ||
      frVoices[0]
    );
  }

  function speakText(text, { cancelPending = false } = {}) {
    if (!state.notifEnabled) return;
    // Bridge natif éventuel si l'app tourne dans un WebView Android avec TextToSpeech
    if (window.AndroidTTS && typeof window.AndroidTTS.speak === 'function') {
      try {
        window.AndroidTTS.speak(String(text));
        return;
      } catch {
        // fallback Web Speech API
      }
    }
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return;
    try {
      if (cancelPending) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = 'fr-FR';
      utter.rate = 0.95;
      utter.pitch = 1.0;
      utter.volume = 1.0;
      const frVoice = pickFrenchVoice();
      if (frVoice) utter.voice = frVoice;
      window.speechSynthesis.speak(utter);
    } catch {
      // synthèse vocale bloquée ou indisponible
    }
  }

  function announceNewOrder(order, { cancelPending = false } = {}) {
    if (!state.notifEnabled) return;
    const parsed = parseClientFromNote(order.note_client);
    const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
    let phrase = 'Commande reçue.';
    if (isTakeaway) {
      phrase = 'Commande à emporter reçue.';
    } else {
      const tableNum = Number(order.table_num);
      if (Number.isFinite(tableNum) && tableNum > 0) {
        phrase = `Commande reçue, table ${tableNum}.`;
      }
    }
    playOrderChime();
    setTimeout(() => speakText(phrase, { cancelPending }), 360);
  }

  function announceNewReservation(res, { cancelPending = false } = {}) {
    if (!state.notifEnabled) return;
    const guests = Number(res && res.nb_personnes) || 0;
    const phrase = guests > 1
      ? `Nouvelle réservation pour ${guests} personnes.`
      : guests === 1
      ? 'Nouvelle réservation pour une personne.'
      : 'Nouvelle réservation reçue.';
    playOrderChime();
    setTimeout(() => speakText(phrase, { cancelPending }), 360);
  }

  if ('speechSynthesis' in window && typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
    window.speechSynthesis.onvoiceschanged = () => { pickFrenchVoice(); };
  }

  function updateNotifButtonUi() {
    const btn = $('btn-notif-toggle');
    const label = $('notif-toggle-label');
    if (!btn || !label) return;
    btn.classList.toggle('is-on', state.notifEnabled);
    btn.setAttribute('aria-pressed', state.notifEnabled ? 'true' : 'false');
    label.textContent = state.notifEnabled ? 'Voix ON' : 'Voix OFF';
  }

  function updatePageTitle() {
    const total = state.unreadCount + state.resUnreadCount;
    if (total > 0) {
      if (state.unreadCount > 0 && state.resUnreadCount > 0) {
        document.title = `(${total}) Nouvelles alertes · Petit Dakar`;
      } else if (state.resUnreadCount > 0) {
        document.title = `(${state.resUnreadCount}) Nouvelle réservation ! · Petit Dakar`;
      } else {
        document.title = `(${state.unreadCount}) Nouvelle commande ! · Petit Dakar`;
      }
    } else {
      document.title = BASE_TITLE;
    }
  }

  function updateUnreadBadge() {
    const badge = $('nav-unread-badge');
    if (!badge) return;
    if (state.unreadCount > 0) {
      badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    updatePageTitle();
  }

  function updateResUnreadBadge() {
    const badge = $('nav-res-badge');
    if (!badge) return;
    if (state.resUnreadCount > 0) {
      badge.textContent = state.resUnreadCount > 99 ? '99+' : String(state.resUnreadCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    updatePageTitle();
  }

  function showLiveNotifCard(order) {
    const stack = $('live-notif-stack');
    if (!stack) return;
    const parsed = parseClientFromNote(order.note_client);
    const clientName = order.client_nom || parsed.clientName;
    const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
    const titleText = isTakeaway
      ? `À emporter #${escapeHtml(order.numero_commande)}${parsed.pickupTime ? ` · ${escapeHtml(parsed.pickupTime)}` : ''}`
      : `Nouvelle commande #${escapeHtml(order.numero_commande)} · Table ${escapeHtml(order.table_num)}`;
    const card = document.createElement('div');
    card.className = 'live-notif-card';
    card.innerHTML = `
      <div class="live-notif-main">
        <div class="live-notif-title">${titleText}</div>
        <div class="live-notif-sub tabular">
          ${clientName ? `${escapeHtml(clientName)} · ` : ''}${formatFCFA(order.total_fcfa)}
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

    while (stack.children.length > 3) {
      stack.lastElementChild.remove();
    }
    setTimeout(removeCard, 12000);
  }

  function showLiveResNotifCard(res) {
    const stack = $('live-notif-stack');
    if (!stack) return;
    const card = document.createElement('div');
    card.className = 'live-notif-card';
    card.innerHTML = `
      <div class="live-notif-main">
        <div class="live-notif-title">
          Réservation #${escapeHtml(res.numero_reservation || '')} · ${escapeHtml(res.nb_personnes)} pers.
        </div>
        <div class="live-notif-sub tabular">
          ${escapeHtml(res.client_nom)} · ${escapeHtml(res.date_reservation)} à ${escapeHtml(res.heure_reservation)}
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
      switchTab('reservations');
    });
    card.querySelector('.live-notif-close').addEventListener('click', removeCard);
    stack.prepend(card);

    while (stack.children.length > 3) {
      stack.lastElementChild.remove();
    }
    setTimeout(removeCard, 12000);
  }

  function triggerNewOrderNotification(order, { isTest = false } = {}) {
    announceNewOrder(order, { cancelPending: isTest });
    if (!isTest && state.activeTab !== 'orders') {
      state.unreadCount += 1;
      updateUnreadBadge();
    }
    showLiveNotifCard(order);

    if (
      state.notifEnabled &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        const parsed = parseClientFromNote(order.note_client);
        const clientName = order.client_nom || parsed.clientName;
        const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
        const title = isTakeaway
          ? `À emporter #${order.numero_commande}${parsed.pickupTime ? ` · ${parsed.pickupTime}` : ''}`
          : `Nouvelle commande #${order.numero_commande} · Table ${order.table_num}`;
        const n = new Notification(title, {
          body: `${clientName ? `${clientName} · ` : ''}${formatFCFA(order.total_fcfa)}`,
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

  function triggerNewReservationNotification(res, { isTest = false } = {}) {
    announceNewReservation(res, { cancelPending: isTest });
    if (!isTest && state.activeTab !== 'reservations') {
      state.resUnreadCount += 1;
      updateResUnreadBadge();
    }
    showLiveResNotifCard(res);

    if (
      state.notifEnabled &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        const n = new Notification(
          `Réservation · ${res.nb_personnes} pers. (${res.date_reservation} ${res.heure_reservation})`,
          {
            body: `${res.client_nom}${res.telephone ? ` · ${res.telephone}` : ''}`,
            tag: `res-${res.id}`,
          }
        );
        n.onclick = () => {
          window.focus();
          switchTab('reservations');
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
    const day = d.getDay();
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
    const pendingActive = valid.filter((o) => o.statut === 'en_attente' || o.statut === 'en_preparation').length;
    return {
      totalCount: orders.length,
      validCount: valid.length,
      cancelled,
      revenue,
      avg,
      pendingActive,
      valid,
    };
  }

  function buildChartSeries(validOrders, period) {
    const now = new Date();
    if (period === 'day') {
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

  function isOrderTakeaway(o) {
    return o.order_mode === 'emporter' || parseClientFromNote(o.note_client).orderMode === 'emporter';
  }

  function todayIsoLocal() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function filterReservationsByPeriod(reservations, period) {
    const list = Array.isArray(reservations) ? reservations : [];
    if (period === 'all') return list;
    const now = new Date();
    const todayIso = todayIsoLocal();
    if (period === 'day') {
      return list.filter((r) => r.date_reservation === todayIso);
    }
    const cutoff = period === 'week' ? startOfWeek(now) : startOfMonth(now);
    const pad = (n) => String(n).padStart(2, '0');
    const cutoffIso = `${cutoff.getFullYear()}-${pad(cutoff.getMonth() + 1)}-${pad(cutoff.getDate())}`;
    return list.filter((r) => String(r.date_reservation || '') >= cutoffIso);
  }

  function buildStackedChartSeries(validOrders, period) {
    const series = buildChartSeries(validOrders, period);
    const enriched = series.buckets.map((b) => ({ ...b, dineRev: 0, empRev: 0 }));
    const now = new Date();
    validOrders.forEach((o) => {
      const dt = new Date(o.created_at);
      const rev = Number(o.total_fcfa) || 0;
      let target = null;
      if (period === 'day') {
        const h = dt.getHours();
        target = enriched.find((x) => h >= x.start && h < x.end) || enriched[0];
      } else if (period === 'week') {
        const k = dt.toDateString();
        target = enriched.find((x) => x.key === k);
      } else if (period === 'month') {
        const ms = startOfMonth(now);
        if (dt >= ms) {
          const dayNum = dt.getDate();
          target = enriched.find((x) => dayNum >= x.start && dayNum <= x.end);
        }
      } else {
        target = enriched.find((x) => x.y === dt.getFullYear() && x.m === dt.getMonth());
      }
      if (target) {
        if (isOrderTakeaway(o)) target.empRev += rev;
        else target.dineRev += rev;
      }
    });
    return { unit: series.unit, buckets: enriched };
  }

  function renderDashLiveQueues() {
    const empEl = $('dash-takeaway-list');
    const resEl = $('dash-reservations-list');

    if (empEl) {
      const activeEmp = state.orders
        .filter((o) => isOrderTakeaway(o) && o.statut !== 'servie' && o.statut !== 'annulee')
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        .slice(0, 6);

      empEl.innerHTML = activeEmp.length
        ? activeEmp
            .map((o) => {
              const meta = STATUS_META[o.statut] || { label: o.statut };
              const parsed = parseClientFromNote(o.note_client);
              const clientName = o.client_nom || parsed.clientName || 'Client';
              const waUrl = buildWhatsAppUrl(o, state.restaurant);
              const telHref = parsed.phone ? `tel:${parsed.phone.replace(/[^\d+]/g, '')}` : '';
              return `
                <div class="dash-live-item">
                  <div class="dash-live-top">
                    <div>
                      <div class="dash-live-title tabular">#${escapeHtml(o.numero_commande)} · ${escapeHtml(clientName)}</div>
                      <div class="dash-live-meta tabular">
                        ${parsed.pickupTime ? `Retrait <strong>${escapeHtml(parsed.pickupTime)}</strong> · ` : ''}${formatFCFA(o.total_fcfa)}
                        ${telHref ? ` · <a href="${escapeHtml(telHref)}" style="color:var(--accent);font-weight:700;">${escapeHtml(parsed.phone)}</a>` : ''}
                      </div>
                    </div>
                    <span class="status-pill status-${escapeHtml(o.statut)}">${meta.label}</span>
                  </div>
                  <div class="dash-live-actions">
                    ${meta.next ? `<button type="button" class="dash-live-btn primary" data-dash-order-next="${escapeHtml(o.id)}" data-dash-order-status="${escapeHtml(meta.next)}">${escapeHtml(meta.nextLabel)}</button>` : ''}
                    <button type="button" class="dash-live-btn" data-open-ticket="${escapeHtml(o.id)}">Ticket</button>
                    <a href="${escapeHtml(safeUrl(waUrl, '#'))}" target="_blank" rel="noopener noreferrer" class="dash-live-btn">WhatsApp</a>
                  </div>
                </div>
              `;
            })
            .join('')
        : `<p class="breakdown-empty">Aucune commande à emporter en cours.</p>`;

      empEl.querySelectorAll('[data-dash-order-next]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            if (state.mode === 'supabase') {
              await updateOrderStatusRemote(btn.dataset.dashOrderNext, btn.dataset.dashOrderStatus);
            } else {
              updateOrderStatus(btn.dataset.dashOrderNext, btn.dataset.dashOrderStatus);
            }
            showToast(
              btn.dataset.dashOrderStatus === 'prete'
                ? 'Nourriture prête ! Client notifié.'
                : `À emporter : ${STATUS_META[btn.dataset.dashOrderStatus].label}`
            );
            await loadOrders();
          } catch (err) {
            showToast(err.message);
          }
        });
      });

      empEl.querySelectorAll('[data-open-ticket]').forEach((btn) => {
        btn.addEventListener('click', () => openTicketModal(btn.dataset.openTicket));
      });
    }

    if (resEl) {
      const todayIso = todayIsoLocal();
      const upcomingRes = (state.reservations || [])
        .filter((r) => r.statut === 'en_attente' || r.statut === 'confirmee')
        .sort((a, b) =>
          `${a.date_reservation || ''} ${a.heure_reservation || ''}`.localeCompare(
            `${b.date_reservation || ''} ${b.heure_reservation || ''}`
          )
        )
        .slice(0, 6);

      resEl.innerHTML = upcomingRes.length
        ? upcomingRes
            .map((r) => {
              const meta = RES_STATUS_META[r.statut] || { label: r.statut };
              const isToday = r.date_reservation === todayIso;
              const waUrl = buildReservationWhatsAppUrl(r, state.restaurant);
              const telHref = r.telephone ? `tel:${String(r.telephone).replace(/[^\d+]/g, '')}` : '';
              return `
                <div class="dash-live-item">
                  <div class="dash-live-top">
                    <div>
                      <div class="dash-live-title">
                        ${escapeHtml(r.client_nom)} · ${escapeHtml(r.nb_personnes)} pers.
                        ${isToday ? '<span class="today-badge">Aujourd’hui</span>' : ''}
                      </div>
                      <div class="dash-live-meta tabular">
                        ${escapeHtml(formatResDate(r.date_reservation))} à <strong>${escapeHtml(r.heure_reservation)}</strong>
                        ${telHref ? ` · <a href="${escapeHtml(telHref)}" style="color:var(--accent);font-weight:700;">${escapeHtml(r.telephone)}</a>` : ''}
                      </div>
                    </div>
                    <span class="status-pill status-${escapeHtml(r.statut)}">${meta.label}</span>
                  </div>
                  <div class="dash-live-actions">
                    ${r.statut === 'en_attente' ? `<button type="button" class="dash-live-btn primary" data-dash-res-status="confirmee" data-dash-res-id="${escapeHtml(r.id)}">Confirmer</button>` : `<button type="button" class="dash-live-btn primary" data-dash-res-status="terminee" data-dash-res-id="${escapeHtml(r.id)}">Terminée</button>`}
                    ${r.statut === 'en_attente' ? `<button type="button" class="dash-live-btn danger" data-dash-res-status="refusee" data-dash-res-id="${escapeHtml(r.id)}">Refuser</button>` : ''}
                    <a href="${escapeHtml(safeUrl(waUrl, '#'))}" target="_blank" rel="noopener noreferrer" class="dash-live-btn">WhatsApp</a>
                  </div>
                </div>
              `;
            })
            .join('')
        : `<p class="breakdown-empty">Aucune réservation en attente ou confirmée.</p>`;

      resEl.querySelectorAll('[data-dash-res-status]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.dashResStatus;
          try {
            if (state.resMode === 'supabase') {
              await updateReservationStatusRemote(btn.dataset.dashResId, next);
            } else {
              updateReservationStatus(btn.dataset.dashResId, next);
            }
            showToast(`Réservation : ${RES_STATUS_META[next].label}`);
            await loadReservations();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
  }

  function renderDashboard() {
    if (!$('tab-dashboard')) return;
    const orders = state.orders;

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

    // Variation vs hier sur la carte Aujourd'hui
    const deltaEl = $('cmp-day-delta');
    if (deltaEl) {
      const todayStart = startOfDay(new Date());
      const yStart = new Date(todayStart.getTime() - 86400000);
      const yOrders = orders.filter((o) => {
        const dt = new Date(o.created_at);
        return dt >= yStart && dt < todayStart;
      });
      const ySum = computeSummary(yOrders);
      if (ySum.revenue > 0) {
        const pct = Math.round(((daySum.revenue - ySum.revenue) / ySum.revenue) * 100);
        deltaEl.classList.remove('hidden', 'is-up', 'is-down', 'is-flat');
        if (pct > 0) {
          deltaEl.classList.add('is-up');
          deltaEl.textContent = `↑ +${pct}% vs hier`;
        } else if (pct < 0) {
          deltaEl.classList.add('is-down');
          deltaEl.textContent = `↓ ${pct}% vs hier`;
        } else {
          deltaEl.classList.add('is-flat');
          deltaEl.textContent = '= vs hier';
        }
      } else {
        deltaEl.classList.add('hidden');
      }
    }

    document.querySelectorAll('[data-jump-period]').forEach((card) => {
      card.classList.toggle('active', card.dataset.jumpPeriod === state.dashPeriod);
    });
    document.querySelectorAll('#dash-period-chips [data-period]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.period === state.dashPeriod);
    });

    const periodLabels = {
      day: `Journée du ${new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())}`,
      week: 'Semaine en cours (du lundi au dimanche)',
      month: new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' }).format(new Date()),
      all: `Historique complet (${orders.length} commandes)`,
    };
    $('dash-period-sub').textContent = periodLabels[state.dashPeriod] || '';

    const periodOrders = filterOrdersByPeriod(orders, state.dashPeriod);
    const sum = computeSummary(periodOrders);

    // Cartes canaux : Sur place / À emporter / Réservations
    const dineValid = sum.valid.filter((o) => !isOrderTakeaway(o));
    const empValid = sum.valid.filter((o) => isOrderTakeaway(o));
    const dineRev = dineValid.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);
    const empRev = empValid.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);
    const totalRevSafe = Math.max(1, sum.revenue);
    const dinePct = sum.revenue > 0 ? Math.round((dineRev / totalRevSafe) * 100) : 0;
    const empPct = sum.revenue > 0 ? Math.round((empRev / totalRevSafe) * 100) : 0;
    const activeEmpGlobal = orders.filter((o) => isOrderTakeaway(o) && o.statut !== 'servie' && o.statut !== 'annulee').length;

    $('ch-dine-share').textContent = `${dinePct} %`;
    $('ch-dine-rev').textContent = formatFCFA(dineRev);
    $('ch-dine-sub').textContent = `${dineValid.length} commande${dineValid.length > 1 ? 's' : ''}`;

    $('ch-emp-share').textContent = `${empPct} %`;
    $('ch-emp-rev').textContent = formatFCFA(empRev);
    $('ch-emp-sub').textContent = `${empValid.length} cmd · ${activeEmpGlobal} en cours`;

    const periodRes = filterReservationsByPeriod(state.reservations, state.dashPeriod);
    const activeRes = periodRes.filter((r) => r.statut === 'en_attente' || r.statut === 'confirmee');
    const pendingResAll = (state.reservations || []).filter((r) => r.statut === 'en_attente').length;
    const guestsTotal = activeRes.reduce((s, r) => s + (Number(r.nb_personnes) || 0), 0);

    $('ch-res-pending').textContent = `${pendingResAll} en attente`;
    $('ch-res-count').textContent = `${periodRes.length} réserv.`;
    $('ch-res-sub').textContent = `${guestsTotal} couvert${guestsTotal > 1 ? 's' : ''} prévu${guestsTotal > 1 ? 's' : ''}`;

    // Barre d'objectif quotidien
    const goal = Math.max(10000, Number(state.dailyGoal) || 150000);
    const goalPct = Math.min(100, Math.round((daySum.revenue / goal) * 100));
    const remaining = Math.max(0, goal - daySum.revenue);
    $('goal-label').textContent = `${formatFCFA(daySum.revenue)} / ${formatFCFA(goal)} (${goalPct} %)`;
    const fillEl = $('goal-fill');
    fillEl.style.width = `${goalPct}%`;
    fillEl.classList.toggle('is-done', daySum.revenue >= goal);
    $('goal-sub').textContent =
      daySum.revenue >= goal
        ? `Objectif atteint ! +${formatFCFA(daySum.revenue - goal)} au-dessus de la cible.`
        : `Encore ${formatFCFA(remaining)} pour atteindre votre objectif du jour.`;

    // Files en direct : À emporter & Prochaines réservations
    renderDashLiveQueues();

    // KPI globaux de la période
    $('dkpi-revenue').textContent = formatFCFA(sum.revenue);
    $('dkpi-revenue-sub').textContent = `${sum.validCount} commande${sum.validCount > 1 ? 's' : ''} validée${sum.validCount > 1 ? 's' : ''}`;
    $('dkpi-orders').textContent = String(sum.validCount);
    $('dkpi-orders-sub').textContent = `${sum.cancelled} annulée${sum.cancelled > 1 ? 's' : ''}`;
    $('dkpi-avg').textContent = formatFCFA(sum.avg);
    $('dkpi-avg-sub').textContent = sum.validCount ? 'Hors commandes annulées' : 'Aucune commande';
    $('dkpi-pending').textContent = String(sum.pendingActive);
    $('dkpi-pending-sub').textContent = sum.pendingActive > 0 ? 'En attente ou en cuisine' : 'Tout est à jour';

    // Top 5 plats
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

    // Insights automatiques
    const insightsEl = $('dash-insights');
    if (insightsEl) {
      const hourCounts = {};
      sum.valid.forEach((o) => {
        const h = new Date(o.created_at).getHours();
        hourCounts[h] = (hourCounts[h] || 0) + 1;
      });
      const peakEntry = Object.entries(hourCounts).sort((a, b) => b[1] - a[1])[0];
      const peakText = peakEntry ? `${String(peakEntry[0]).padStart(2, '0')}h–${String((Number(peakEntry[0]) + 1) % 24).padStart(2, '0')}h` : '—';
      const starDish = topDishes[0];
      const todayIso = todayIsoLocal();
      const todayGuests = (state.reservations || [])
        .filter((r) => r.date_reservation === todayIso && (r.statut === 'en_attente' || r.statut === 'confirmee'))
        .reduce((s, r) => s + (Number(r.nb_personnes) || 0), 0);

      insightsEl.innerHTML = `
        <div class="insight-card">
          <div class="insight-label">Plat star</div>
          <div class="insight-value" title="${escapeHtml(starDish ? starDish.name : '—')}">${escapeHtml(starDish ? starDish.name : '—')}</div>
          <div class="insight-sub tabular">${starDish ? `${starDish.qty} vendu${starDish.qty > 1 ? 's' : ''}` : 'Aucune vente'}</div>
        </div>
        <div class="insight-card">
          <div class="insight-label">Heure de pointe</div>
          <div class="insight-value tabular">${escapeHtml(peakText)}</div>
          <div class="insight-sub tabular">${peakEntry ? `${peakEntry[1]} commande${peakEntry[1] > 1 ? 's' : ''}` : 'En attente de données'}</div>
        </div>
        <div class="insight-card">
          <div class="insight-label">Couverts aujourd’hui</div>
          <div class="insight-value tabular">${todayGuests} pers.</div>
          <div class="insight-sub">${pendingResAll} demande${pendingResAll > 1 ? 's' : ''} à confirmer</div>
        </div>
        <div class="insight-card">
          <div class="insight-label">Part à emporter</div>
          <div class="insight-value tabular">${empPct} %</div>
          <div class="insight-sub tabular">${empValid.length} cmd · ${formatFCFA(empRev)}</div>
        </div>
      `;
    }

    // Graphique empilé en barres (Sur place = Or / À emporter = Bleu)
    const { unit, buckets } = buildStackedChartSeries(sum.valid, state.dashPeriod);
    $('chart-unit-label').textContent = unit;
    const maxRev = Math.max(1, ...buckets.map((b) => b.rev));
    $('dash-bar-chart').innerHTML = buckets
      .map((b) => {
        const dinePctBar = b.dineRev > 0 ? Math.max(4, Math.round((b.dineRev / maxRev) * 100)) : 0;
        const empPctBar = b.empRev > 0 ? Math.max(4, Math.round((b.empRev / maxRev) * 100)) : 0;
        const tip = `${b.label} : ${formatFCFA(b.rev)} (Sur place : ${formatFCFA(b.dineRev)} · À emporter : ${formatFCFA(b.empRev)} · ${b.count} cmd)`;
        return `
          <div class="bar-col" title="${escapeHtml(tip)}">
            <div class="bar-val tabular">${b.rev > 0 ? (b.rev >= 1000 ? `${Math.round(b.rev / 1000)}k` : b.rev) : ''}</div>
            <div class="bar-track is-stacked">
              ${empPctBar > 0 ? `<div class="bar-seg is-emp" style="height:${empPctBar}%"></div>` : ''}
              ${dinePctBar > 0 ? `<div class="bar-seg is-dine" style="height:${dinePctBar}%"></div>` : ''}
              ${b.rev === 0 ? `<div class="bar-fill is-zero" style="height:2%"></div>` : ''}
            </div>
            <div class="bar-label">${escapeHtml(b.label)}</div>
          </div>
        `;
      })
      .join('');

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

    // Tables les plus actives (sépare les commandes À emporter)
    const tableMap = {};
    sum.valid.forEach((o) => {
      const isTakeaway = isOrderTakeaway(o);
      const k = isTakeaway ? 'emporter' : `table-${o.table_num}`;
      const label = isTakeaway ? 'À emporter' : `Table ${o.table_num}`;
      if (!tableMap[k]) tableMap[k] = { label, count: 0, rev: 0 };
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
              <span class="breakdown-name"><strong>${escapeHtml(t.label)}</strong> (${t.count} cmd)</span>
              <strong class="tabular">${formatFCFA(t.rev)}</strong>
            </div>
            <div class="breakdown-track"><div class="breakdown-fill" style="width:${Math.round((t.rev / maxTableRev) * 100)}%"></div></div>
          </div>`
          )
          .join('')
      : `<p class="breakdown-empty">Aucune table active sur cette période.</p>`;

    // Répartition des statuts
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
    const headers = ['Numero', 'Date', 'Mode', 'Table', 'Client', 'Telephone', 'Retrait', 'Statut', 'Total_FCFA', 'Articles', 'Note'];
    const esc = csvSafe;
    const csv = [
      headers.join(';'),
      ...rows.map((o) => {
        const parsed = parseClientFromNote(o.note_client);
        const clientName = o.client_nom || parsed.clientName;
        const isTakeaway = o.order_mode === 'emporter' || parsed.orderMode === 'emporter';
        return [
          o.numero_commande,
          o.created_at,
          isTakeaway ? 'À emporter' : 'Sur place',
          isTakeaway ? '' : o.table_num,
          clientName,
          parsed.phone || '',
          parsed.pickupTime || '',
          o.statut,
          o.total_fcfa,
          (o.items_json || []).map((i) => `${i.quantite}x ${i.nom}`).join(' | '),
          parsed.noteText || '',
        ]
          .map(esc)
          .join(';');
      }),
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
  }

  /* ---- Écran Cuisine (KDS) plein écran ---- */
  let kdsOpen = false;
  let kdsTickTimer = null;

  function updateKdsClock() {
    const el = $('kds-clock');
    if (!el) return;
    try {
      el.textContent = new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'Africa/Abidjan',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date());
    } catch {
      el.textContent = new Date().toTimeString().slice(0, 5);
    }
  }

  function renderKds() {
    const grid = $('kds-grid');
    const sub = $('kds-sub');
    if (!grid) return;
    updateKdsClock();

    const active = state.orders
      .filter((o) => o.statut === 'en_attente' || o.statut === 'en_preparation' || o.statut === 'prete')
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    if (sub) {
      sub.textContent = `${active.length} ${active.length > 1 ? 'commandes actives' : 'commande active'} · ${state.restaurant.nom || 'Petit Dakar - Vridi'}`;
    }

    if (!active.length) {
      grid.innerHTML = `<div class="kds-empty">Aucune commande en cours en cuisine. Tout est à jour !</div>`;
      return;
    }

    const nowMs = Date.now();
    grid.innerHTML = active
      .map((order) => {
        const parsed = parseClientFromNote(order.note_client);
        const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
        const clientName = order.client_nom || parsed.clientName;
        const mins = Math.max(0, Math.floor((nowMs - new Date(order.created_at).getTime()) / 60000));
        const isWarn = mins >= 10 && mins < 20;
        const isLate = mins >= 20;
        const timerCls = isLate ? 'is-late' : isWarn ? 'is-warn' : '';
        const cardCls =
          order.statut === 'prete'
            ? 'is-ready'
            : order.statut === 'en_preparation'
            ? 'is-prep'
            : 'is-new';
        const modeLabel = isTakeaway
          ? `À emporter${parsed.pickupTime ? ` · ${escapeHtml(parsed.pickupTime)}` : ''}`
          : `Table ${escapeHtml(order.table_num)}`;
        const itemsHtml = (order.items_json || [])
          .map((i) => `<li><span class="kds-qty tabular">${escapeHtml(i.quantite)}×</span><span>${escapeHtml(i.nom)}</span></li>`)
          .join('');
        const nextBtn =
          order.statut === 'prete'
            ? `<div class="kds-ready-badge">Nourriture prête · Client notifié</div>`
            : `<button type="button" class="kds-action-btn is-ready" data-kds-id="${escapeHtml(order.id)}" data-kds-next="prete">Nourriture prête</button>`;

        return `
          <article class="kds-card ${cardCls} ${isLate && order.statut !== 'prete' ? 'is-late' : ''}">
            <div class="kds-card-top">
              <div>
                <div class="kds-num tabular">#${escapeHtml(order.numero_commande)}${
                  order.paiement_statut === 'paye'
                    ? ` <span class="pay-pill is-paid">Payée</span>`
                    : order.paiement_statut === 'en_attente'
                    ? ` <span class="pay-pill is-pending">Attente</span>`
                    : parsed.paymentMethod === 'caisse'
                    ? ` <span class="pay-pill is-cash">À la caisse</span>`
                    : ''
                }</div>
                <div class="kds-mode">${modeLabel}${clientName ? ` · ${escapeHtml(clientName)}` : ''}</div>
              </div>
              <span class="kds-timer tabular ${timerCls}">${mins < 1 ? 'À l’instant' : `+${mins} min`}</span>
            </div>
            <ul class="kds-items">${itemsHtml}</ul>
            ${parsed.noteText ? `<p class="kds-note">${escapeHtml(parsed.noteText)}</p>` : ''}
            ${nextBtn}
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-kds-next]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          if (state.mode === 'supabase') {
            await updateOrderStatusRemote(btn.dataset.kdsId, btn.dataset.kdsNext);
          } else {
            updateOrderStatus(btn.dataset.kdsId, btn.dataset.kdsNext);
          }
          showToast(
            btn.dataset.kdsNext === 'prete'
              ? 'Nourriture prête ! Client notifié.'
              : `Statut : ${STATUS_META[btn.dataset.kdsNext].label}`
          );
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function openKds() {
    const overlay = $('kds-overlay');
    if (!overlay) return;
    kdsOpen = true;
    overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderKds();
    clearInterval(kdsTickTimer);
    kdsTickTimer = setInterval(() => {
      if (kdsOpen) renderKds();
    }, 30000);
  }

  function closeKds() {
    const overlay = $('kds-overlay');
    if (!overlay) return;
    kdsOpen = false;
    overlay.classList.add('hidden');
    document.body.style.overflow = '';
    clearInterval(kdsTickTimer);
    kdsTickTimer = null;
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
    if (kdsOpen) renderKds();

    const visible = orders.filter(
      (o) => state.statusFilter === 'all' || o.statut === state.statusFilter
    );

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
        const parsed = parseClientFromNote(order.note_client);
        const clientName = order.client_nom || parsed.clientName;
        const isTakeaway = order.order_mode === 'emporter' || parsed.orderMode === 'emporter';
        const noteText = parsed.noteText;
        const phoneHref = parsed.phone ? `tel:${parsed.phone.replace(/[^\d+]/g, '')}` : '';
        const itemsHtml = (order.items_json || [])
          .map(
            (i) =>
              `<li><span><strong>${i.quantite}×</strong> ${escapeHtml(i.nom)}</span><span class="tabular">${formatFCFA(i.sous_total_fcfa)}</span></li>`
          )
          .join('');
        const waUrl = buildWhatsAppUrl(order, state.restaurant);

        return `
          <article class="order-card ${order.statut === 'en_attente' ? 'is-new' : ''}">
            <div class="order-top">
              <div>
                <div class="order-id tabular">Commande #${escapeHtml(order.numero_commande)}${isTakeaway ? '' : ` · Table ${escapeHtml(order.table_num)}`}${
                  order.paiement_statut === 'paye'
                    ? `<span class="pay-pill is-paid">Payée</span>`
                    : order.paiement_statut === 'en_attente'
                    ? `<span class="pay-pill is-pending">Attente paiement</span>`
                    : order.paiement_statut === 'echoue'
                    ? `<span class="pay-pill is-failed">Paiement échoué</span>`
                    : parsed.paymentMethod === 'caisse'
                    ? `<span class="pay-pill is-cash">À la caisse</span>`
                    : ''
                }</div>
                <div class="order-meta">${formatDateShort(order.created_at)} à ${formatTime(order.created_at)}</div>
                <div>
                  ${isTakeaway ? `<span class="order-mode-badge is-takeaway">À emporter${parsed.pickupTime ? ` · ${escapeHtml(parsed.pickupTime)}` : ''}</span>` : ''}
                  ${clientName ? `<span class="order-client-line">Client : ${escapeHtml(clientName)}</span>` : ''}
                </div>
                ${parsed.phone ? `<a href="${escapeHtml(phoneHref)}" class="order-phone-link">${escapeHtml(parsed.phone)}</a>` : ''}
              </div>
              <span class="status-pill status-${order.statut}">${meta.label}</span>
            </div>

            <ul class="order-items">${itemsHtml}</ul>

            ${noteText ? `<p class="order-note">Note : ${escapeHtml(noteText)}</p>` : ''}

            <div class="order-total">
              <span>Total</span>
              <span class="tabular">${formatFCFA(order.total_fcfa)}</span>
            </div>

            <div class="order-actions">
              ${
                meta.next
                  ? `<button type="button" class="btn-status primary" data-next="${escapeHtml(order.id)}" data-status="${escapeHtml(meta.next)}">${escapeHtml(meta.nextLabel)}</button>`
                  : ''
              }
              <button type="button" class="btn-status" data-open-ticket="${escapeHtml(order.id)}" style="flex:0 0 auto;min-width:auto;">Ticket</button>
              <a href="${escapeHtml(safeUrl(waUrl, '#'))}" target="_blank" rel="noopener noreferrer" class="btn-status" style="text-align:center;">WhatsApp</a>
              ${
                order.statut !== 'annulee' && order.statut !== 'servie' && order.statut !== 'prete'
                  ? `<button type="button" class="btn-status danger" data-cancel="${escapeHtml(order.id)}" title="Annuler">Annuler</button>`
                  : state.mode === 'supabase'
                  ? `<button type="button" class="btn-status danger" data-del-order="${escapeHtml(order.id)}" title="Supprimer">×</button>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-open-ticket]').forEach((btn) => {
      btn.addEventListener('click', () => openTicketModal(btn.dataset.openTicket));
    });

    grid.querySelectorAll('[data-next]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          if (state.mode === 'supabase') {
            await updateOrderStatusRemote(btn.dataset.next, btn.dataset.status);
          } else {
            updateOrderStatus(btn.dataset.next, btn.dataset.status);
          }
          showToast(
            btn.dataset.status === 'prete'
              ? 'Nourriture prête ! Client notifié.'
              : `Statut : ${STATUS_META[btn.dataset.status].label}`
          );
          await loadOrders();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = state.orders.find((o) => String(o.id) === String(btn.dataset.cancel));
        const label = order
          ? `Commande #${order.numero_commande} (${formatFCFA(order.total_fcfa)})`
          : 'cette commande';
        requireDeletePin({
          title: 'Annuler la commande',
          summary: `Saisissez le code patronne pour annuler ${label}.`,
          confirmLabel: 'Annuler la commande',
          onConfirm: async () => {
            if (state.mode === 'supabase') {
              await updateOrderStatusRemote(btn.dataset.cancel, 'annulee');
            } else {
              updateOrderStatus(btn.dataset.cancel, 'annulee');
            }
            logDeleteAudit('Annulation', label);
            showToast('Commande annulée');
            await loadOrders();
          },
        });
      });
    });

    grid.querySelectorAll('[data-del-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = state.orders.find((o) => String(o.id) === String(btn.dataset.delOrder));
        const label = order
          ? `Commande #${order.numero_commande} (${formatFCFA(order.total_fcfa)})`
          : 'cette commande';
        requireDeletePin({
          title: 'Supprimer la commande',
          summary: `Action définitive : saisissez le code patronne pour supprimer ${label}.`,
          confirmLabel: 'Supprimer',
          onConfirm: async () => {
            await deleteOrderRemote(btn.dataset.delOrder);
            logDeleteAudit('Suppression', label);
            showToast('Commande supprimée');
            await loadOrders();
          },
        });
      });
    });
  }

  /* ---- Onglet Réservations de table à distance ---- */
  function formatResDate(isoDate) {
    try {
      const [y, m, d] = String(isoDate || '').split('-').map(Number);
      if (!y || !m || !d) return isoDate || '';
      return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' }).format(
        new Date(y, m - 1, d)
      );
    } catch {
      return isoDate || '';
    }
  }

  async function loadReservations({ notifyNew = false } = {}) {
    let list = [];
    if (state.mode === 'supabase') {
      try {
        list = await fetchAdminReservations();
        state.resMode = 'supabase';
      } catch (err) {
        if (err && err.code === 'RESERVATIONS_TABLE_MISSING') {
          state.resMode = 'local';
          list = getReservations();
        } else {
          showToast(err.message || 'Impossible de charger les réservations.');
          return;
        }
      }
    } else {
      state.resMode = 'local';
      list = getReservations();
    }

    if (state.resInitialLoaded && notifyNew) {
      const newcomers = list.filter((r) => !state.knownResIds.has(r.id));
      newcomers.reverse().forEach((r) => triggerNewReservationNotification(r));
    }
    state.reservations = list;
    state.knownResIds = new Set(list.map((r) => r.id));
    state.resInitialLoaded = true;

    renderDashboard();
    renderReservations();
  }

  function renderResChips(reservations) {
    const el = $('admin-res-chips');
    if (!el) return;
    const counts = {
      all: reservations.length,
      en_attente: reservations.filter((r) => r.statut === 'en_attente').length,
      confirmee: reservations.filter((r) => r.statut === 'confirmee').length,
      refusee: reservations.filter((r) => r.statut === 'refusee').length,
      terminee: reservations.filter((r) => r.statut === 'terminee').length,
    };

    el.innerHTML = Object.entries(counts)
      .map(
        ([key, count]) =>
          `<button type="button" class="cat-chip ${state.resFilter === key ? 'active' : ''}" data-res-filter="${key}">${RES_STATUS_META[key].label} (${count})</button>`
      )
      .join('');

    el.querySelectorAll('[data-res-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.resFilter = btn.dataset.resFilter;
        renderReservations();
      });
    });
  }

  function renderReservations() {
    const grid = $('res-grid');
    if (!grid) return;

    const notice = $('admin-res-notice');
    if (notice) {
      if (state.mode === 'supabase' && state.resMode !== 'supabase') {
        notice.classList.remove('hidden');
        notice.innerHTML =
          '<strong>Synchro cloud en attente :</strong> exécutez <code>supabase/upgrade_reservations.sql</code> dans Supabase → SQL Editor pour centraliser toutes les réservations à distance entre tous les appareils.';
      } else {
        notice.classList.add('hidden');
      }
    }

    const list = state.reservations || [];
    const pending = list.filter((r) => r.statut === 'en_attente').length;
    const confirmed = list.filter((r) => r.statut === 'confirmee').length;
    const guests = list
      .filter((r) => r.statut === 'en_attente' || r.statut === 'confirmee')
      .reduce((s, r) => s + (Number(r.nb_personnes) || 0), 0);

    $('res-kpi-total').textContent = String(list.length);
    $('res-kpi-pending').textContent = String(pending);
    $('res-kpi-confirmed').textContent = String(confirmed);
    $('res-kpi-guests').textContent = String(guests);

    renderResChips(list);

    const visible = list.filter((r) => state.resFilter === 'all' || r.statut === state.resFilter);
    if (visible.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">
        <p style="margin:0 0 6px;font-weight:700;color:var(--ink);">Aucune réservation à afficher</p>
        <p style="margin:0;font-size:13px;">Les demandes de réservation envoyées depuis l’onglet « Réserver » apparaîtront ici.</p>
      </div>`;
      return;
    }

    grid.innerHTML = visible
      .map((r) => {
        const meta = RES_STATUS_META[r.statut] || { label: r.statut };
        const telHref = r.telephone ? `tel:${String(r.telephone).replace(/[^\d+]/g, '')}` : '';
        const waUrl = buildReservationWhatsAppUrl(r, state.restaurant);
        const guestLabel = `${r.nb_personnes} ${Number(r.nb_personnes) > 1 ? 'personnes' : 'personne'}`;

        const actions = [];
        if (r.statut === 'en_attente') {
          actions.push(`<button type="button" class="btn-status primary" data-res-status="confirmee" data-res-id="${escapeHtml(r.id)}">Confirmer</button>`);
          actions.push(`<button type="button" class="btn-status danger" data-res-status="refusee" data-res-id="${escapeHtml(r.id)}">Refuser</button>`);
        } else if (r.statut === 'confirmee') {
          actions.push(`<button type="button" class="btn-status primary" data-res-status="terminee" data-res-id="${escapeHtml(r.id)}">Terminée</button>`);
        }
        actions.push(`<a href="${escapeHtml(safeUrl(waUrl, '#'))}" target="_blank" rel="noopener noreferrer" class="btn-status" style="text-align:center;">WhatsApp</a>`);
        if (state.resMode === 'supabase' && (r.statut === 'refusee' || r.statut === 'terminee')) {
          actions.push(`<button type="button" class="btn-status danger" data-del-res="${escapeHtml(r.id)}" title="Supprimer">×</button>`);
        }

        return `
          <article class="res-card ${r.statut === 'en_attente' ? 'is-new' : ''}">
            <div class="order-top">
              <div>
                <div class="order-id tabular">Réservation #${escapeHtml(r.numero_reservation || '')}</div>
                <div class="order-meta">Reçue le ${formatDateShort(r.created_at)} à ${formatTime(r.created_at)}</div>
                <div class="order-client-line">${escapeHtml(r.client_nom)}</div>
              </div>
              <span class="status-pill status-${escapeHtml(r.statut)}">${meta.label}</span>
            </div>

            <div class="res-details">
              <div>
                <span class="res-detail-label">Date</span>
                <span class="res-detail-val">${escapeHtml(formatResDate(r.date_reservation))}</span>
              </div>
              <div>
                <span class="res-detail-label">Heure</span>
                <span class="res-detail-val tabular">${escapeHtml(r.heure_reservation)}</span>
              </div>
              <div>
                <span class="res-detail-label">Personnes</span>
                <span class="res-detail-val tabular">${escapeHtml(guestLabel)}</span>
              </div>
              <div>
                <span class="res-detail-label">Téléphone</span>
                ${telHref ? `<a href="${escapeHtml(telHref)}" class="res-detail-val" style="color:var(--accent);text-decoration:underline;">${escapeHtml(r.telephone)}</a>` : `<span class="res-detail-val">—</span>`}
              </div>
            </div>

            ${r.note ? `<p class="order-note">Note : ${escapeHtml(r.note)}</p>` : ''}

            <div class="order-actions">${actions.join('')}</div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-res-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = btn.dataset.resStatus;
        try {
          if (state.resMode === 'supabase') {
            await updateReservationStatusRemote(btn.dataset.resId, next);
          } else {
            updateReservationStatus(btn.dataset.resId, next);
          }
          showToast(`Réservation : ${RES_STATUS_META[next].label}`);
          await loadReservations();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    grid.querySelectorAll('[data-del-res]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = (state.reservations || []).find((r) => String(r.id) === String(btn.dataset.delRes));
        const label = res
          ? `Réservation #${res.numero_reservation || ''} · ${res.client_nom}`
          : 'cette réservation';
        requireDeletePin({
          title: 'Supprimer la réservation',
          summary: `Action définitive : saisissez le code patronne pour supprimer ${label}.`,
          confirmLabel: 'Supprimer',
          onConfirm: async () => {
            await deleteReservationRemote(btn.dataset.delRes);
            logDeleteAudit('Suppression réservation', label);
            showToast('Réservation supprimée');
            await loadReservations();
          },
        });
      });
    });
  }

  /* ---- Rapport du jour (Z de caisse) & Ticket 80mm ---- */
  function openZReportModal() {
    const todayOrders = filterOrdersByPeriod(state.orders, 'day');
    const sum = computeSummary(todayOrders);
    const dineValid = sum.valid.filter((o) => !isOrderTakeaway(o));
    const empValid = sum.valid.filter((o) => isOrderTakeaway(o));
    const dineRev = dineValid.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);
    const empRev = empValid.reduce((s, o) => s + (Number(o.total_fcfa) || 0), 0);

    const todayIso = todayIsoLocal();
    const todayRes = (state.reservations || []).filter((r) => r.date_reservation === todayIso);
    const confirmedRes = todayRes.filter((r) => r.statut === 'confirmee' || r.statut === 'terminee');
    const pendingRes = todayRes.filter((r) => r.statut === 'en_attente');
    const guests = todayRes
      .filter((r) => r.statut !== 'refusee')
      .reduce((s, r) => s + (Number(r.nb_personnes) || 0), 0);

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

    const dateLabel = new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date());

    const goal = Math.max(10000, Number(state.dailyGoal) || 150000);
    const goalPct = Math.round((sum.revenue / goal) * 100);

    $('zreport-content').innerHTML = `
      <div class="zreport-head">
        <div style="font-family:var(--font-display);font-size:18px;font-weight:700;">${escapeHtml(state.restaurant.nom)}</div>
        <div style="font-size:12px;color:var(--ink-secondary);margin-top:2px;">Rapport de clôture — ${escapeHtml(dateLabel)}</div>
      </div>

      <div class="zreport-row is-total">
        <span>CA du jour</span>
        <span class="tabular">${formatFCFA(sum.revenue)}</span>
      </div>
      <div class="zreport-row"><span>Commandes valides</span><strong class="tabular">${sum.validCount}</strong></div>
      <div class="zreport-row"><span>Commandes annulées</span><strong class="tabular">${sum.cancelled}</strong></div>
      <div class="zreport-row"><span>Panier moyen</span><strong class="tabular">${formatFCFA(sum.avg)}</strong></div>
      <div class="zreport-row"><span>Objectif quotidien</span><strong class="tabular">${goalPct} % (${formatFCFA(goal)})</strong></div>

      <div class="zreport-section-title">Par canal</div>
      <div class="zreport-row"><span>Sur place (${dineValid.length} cmd)</span><strong class="tabular">${formatFCFA(dineRev)}</strong></div>
      <div class="zreport-row"><span>À emporter (${empValid.length} cmd)</span><strong class="tabular">${formatFCFA(empRev)}</strong></div>

      <div class="zreport-section-title">Réservations du jour</div>
      <div class="zreport-row"><span>Total réservations</span><strong class="tabular">${todayRes.length} (${guests} pers.)</strong></div>
      <div class="zreport-row"><span>Confirmées / Terminées</span><strong class="tabular">${confirmedRes.length}</strong></div>
      <div class="zreport-row"><span>En attente</span><strong class="tabular">${pendingRes.length}</strong></div>

      ${
        topDishes.length
          ? `<div class="zreport-section-title">Top 5 plats</div>
             ${topDishes.map((d, i) => `<div class="zreport-row"><span>#${i + 1} ${escapeHtml(d.name)} (${d.qty}×)</span><strong class="tabular">${formatFCFA(d.rev)}</strong></div>`).join('')}`
          : ''
      }
    `;

    const waLines = [
      `*📊 Rapport du jour — ${state.restaurant.nom}*`,
      `🗓️ ${dateLabel}`,
      '',
      `💰 *CA total : ${formatFCFA(sum.revenue)}* (${goalPct}% de l'objectif)`,
      `🧾 Commandes valides : ${sum.validCount} (${sum.cancelled} annulée${sum.cancelled > 1 ? 's' : ''})`,
      `📈 Panier moyen : ${formatFCFA(sum.avg)}`,
      '',
      `🍽️ Sur place : ${dineValid.length} cmd — ${formatFCFA(dineRev)}`,
      `🛍️ À emporter : ${empValid.length} cmd — ${formatFCFA(empRev)}`,
      `📅 Réservations : ${todayRes.length} (${guests} pers., ${pendingRes.length} en attente)`,
    ];
    if (topDishes.length) {
      waLines.push('', '*🔥 Top plats :*');
      topDishes.forEach((d, i) => waLines.push(`${i + 1}. ${d.name} — ${d.qty}× (${formatFCFA(d.rev)})`));
    }
    const text = waLines.join('\n');
    state.lastZReportText = text;
    const phone = String(state.restaurant.whatsapp || '+2250700991838').replace(/[^\d]/g, '');
    $('zreport-wa-link').href = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
    $('zreport-modal').classList.add('open');
  }

  function printHtmlAsTicket(innerHtml) {
    const prevFrame = document.getElementById('ticket-print-frame');
    if (prevFrame) prevFrame.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'ticket-print-frame';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '72mm';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const buildDoc = (pageHeightMm) => `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <title>Ticket Petit Dakar - Vridi</title>
  <style>
    @page {
      size: 72mm ${pageHeightMm}mm;
      margin: 0mm;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 72mm;
      height: 100%;
      background: #FFFFFF;
      color: #000000;
      font-family: Arial, 'Helvetica Neue', Helvetica, sans-serif;
      font-size: 10.5pt;
      font-weight: 700;
      line-height: 1.38;
      vertical-align: top;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .ticket-paper {
      position: absolute;
      top: 0;
      left: 0;
      width: 72mm;
      padding: 0.5mm 2mm 4mm;
      margin: 0;
      background: #FFFFFF;
      color: #000000;
    }
    .ticket-center {
      text-align: center;
      margin-top: 0;
    }
    .ticket-brand {
      display: block;
      font-size: 14.5pt;
      font-weight: 900;
      letter-spacing: 0.2pt;
      margin: 0 0 1mm;
    }
    .ticket-sep {
      border-top: 1.5px dashed #000000;
      margin: 2.2mm 0;
    }
    .ticket-line {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 2mm;
      margin: 1.2mm 0;
    }
    .ticket-line > span:first-child {
      flex: 1;
      min-width: 0;
      word-break: break-word;
    }
    .ticket-line > span:last-child,
    .ticket-price {
      flex-shrink: 0;
      white-space: nowrap;
      text-align: right;
    }
    .ticket-total {
      font-size: 14pt;
      font-weight: 900;
      margin-top: 1.5mm;
    }
  </style>
</head>
<body>
  <div class="ticket-paper">${innerHtml}</div>
</body>
</html>`;

    const doc = iframe.contentDocument || iframe.contentWindow.document;
    doc.open();
    doc.write(buildDoc(297));
    doc.close();

    setTimeout(() => {
      try {
        const paperEl = doc.querySelector('.ticket-paper');
        const pxHeight = paperEl ? paperEl.scrollHeight : 320;
        const mmHeight = Math.max(297, Math.ceil((pxHeight / 96) * 25.4) + 10);
        const styleEl = doc.querySelector('style');
        if (styleEl) {
          styleEl.textContent = styleEl.textContent.replace(
            /size:\s*72mm\s+\d+mm;/,
            `size: 72mm ${mmHeight}mm;`
          );
        }
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch {
        showToast('Impossible de lancer l’impression du ticket.');
      } finally {
        setTimeout(() => {
          const el = document.getElementById('ticket-print-frame');
          if (el) el.remove();
        }, 60000);
      }
    }, 100);
  }

  function openTicketModal(orderId) {
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return;
    const parsed = parseClientFromNote(order.note_client);
    const clientName = order.client_nom || parsed.clientName;
    const isTakeaway = isOrderTakeaway(order);
    const itemsHtml = (order.items_json || [])
      .map(
        (i) =>
          `<div class="ticket-line"><span>${i.quantite}x ${escapeHtml(i.nom)}</span><span class="ticket-price">${formatFCFA(i.sous_total_fcfa)}</span></div>`
      )
      .join('');

    const html = `
      <div class="ticket-center">
        <strong class="ticket-brand">${escapeHtml(state.restaurant.nom)}</strong>
        <span>${escapeHtml(state.restaurant.sousTitre || "Saveurs d'ici et d'ailleurs")}</span><br />
        <span>Tél : ${escapeHtml(state.restaurant.telephone || '07 00 99 18 38')}</span>
      </div>
      <div class="ticket-sep"></div>
      <div class="ticket-line"><strong>CMD #${escapeHtml(order.numero_commande)}</strong><span>${formatDateShort(order.created_at)} ${formatTime(order.created_at)}</span></div>
      <div class="ticket-line"><span>Mode :</span><strong>${isTakeaway ? `À EMPORTER${parsed.pickupTime ? ` (${escapeHtml(parsed.pickupTime)})` : ''}` : `TABLE ${escapeHtml(order.table_num)}`}</strong></div>
      ${clientName ? `<div class="ticket-line"><span>Client :</span><span>${escapeHtml(clientName)}</span></div>` : ''}
      ${parsed.phone ? `<div class="ticket-line"><span>Tél :</span><span>${escapeHtml(parsed.phone)}</span></div>` : ''}
      <div class="ticket-sep"></div>
      ${itemsHtml}
      ${parsed.noteText ? `<div class="ticket-sep"></div><div>Note : ${escapeHtml(parsed.noteText)}</div>` : ''}
      <div class="ticket-sep"></div>
      <div class="ticket-line ticket-total"><span>TOTAL</span><span class="ticket-price">${formatFCFA(order.total_fcfa)}</span></div>
      <div class="ticket-sep"></div>
      <div class="ticket-center">Merci pour votre confiance !</div>
    `;
    $('ticket-preview-content').innerHTML = html;
    $('ticket-modal').dataset.lastHtml = html;
    $('ticket-modal').classList.add('open');
  }

  /* ---- Plats, Prix & Disponibilité ---- */
  function renderMenuManager() {
    const allPlats = getPlats();
    const categories = getCategories();
    const catById = Object.fromEntries(categories.map((c) => [c.id, c.nom]));

    const catSelect = $('admin-menu-cat');
    if (catSelect) {
      const currentVal = state.menuCat || 'all';
      catSelect.innerHTML =
        `<option value="all">Toutes catégories (${allPlats.length})</option>` +
        categories
          .map((c) => {
            const cnt = allPlats.filter((p) => p.categorie_id === c.id).length;
            return `<option value="${c.id}" ${c.id === currentVal ? 'selected' : ''}>${escapeHtml(c.nom)} (${cnt})</option>`;
          })
          .join('');
    }

    const q = (state.menuSearch || '').trim().toLowerCase();
    const plats = allPlats.filter((p) => {
      if (state.menuCat !== 'all' && p.categorie_id !== state.menuCat) return false;
      if (state.menuUnavailOnly && p.disponible) return false;
      if (q && !`${p.nom} ${p.description || ''} ${catById[p.categorie_id] || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!plats.length) {
      $('admin-menu-list').innerHTML = `<p class="breakdown-empty" style="padding:18px 0;text-align:center;">Aucun plat ne correspond à votre filtre.</p>`;
      return;
    }

    $('admin-menu-list').innerHTML = plats
      .map(
        (p) => `
        <div class="dish-admin-row" style="flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:12px;min-width:200px;flex:1;">
            <img src="${escapeHtml(safeUrl(p.photo_url))}" alt="${escapeHtml(p.nom)}" class="dish-admin-thumb" />
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:14px;">${escapeHtml(p.nom)}</div>
              <div style="font-size:12px;color:var(--ink-muted);">${escapeHtml(catById[p.categorie_id] || '')}</div>
              <div class="tabular" style="font-size:12.5px;color:var(--ink-secondary);font-weight:600;">${
                p.variantes
                  ? p.variantes.map((v) => `${escapeHtml(v.label)}: ${formatFCFA(v.prix_fcfa)}`).join(' · ')
                  : formatFCFA(p.prix_fcfa)
              }</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            ${
              state.mode === 'supabase'
                ? `<button type="button" class="qr-card-btn" data-edit-plat="${escapeHtml(p.id)}">Modifier</button>
                   <button type="button" class="qr-card-btn" style="color:#991B1B;border-color:#FECACA;" data-del-plat="${escapeHtml(p.id)}">Supprimer</button>`
                : ''
            }
            <label class="toggle">
              <span>${p.disponible ? 'Dispo' : 'Épuisé'}</span>
              <input type="checkbox" ${p.disponible ? 'checked' : ''} data-toggle-plat="${escapeHtml(p.id)}" />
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
      btn.addEventListener('click', () => {
        const plat = getPlats().find((p) => p.id === btn.dataset.delPlat);
        if (!plat) return;
        requireDeletePin({
          title: 'Supprimer le plat',
          summary: `Action définitive : saisissez le code patronne pour supprimer « ${plat.nom} » du menu.`,
          confirmLabel: 'Supprimer',
          onConfirm: async () => {
            await deletePlatRemote(plat.id);
            logDeleteAudit('Suppression plat', plat.nom);
            showToast('Plat supprimé');
            renderMenuManager();
          },
        });
      });
    });
  }

  function openDishModal(platId = null) {
    const categories = getCategories();
    $('dish-cat').innerHTML = categories
      .map((c) => `<option value="${c.id}">${escapeHtml(c.nom)}</option>`)
      .join('');

    $('dish-photo-file').value = '';
    const presetSel = $('dish-photo-preset');
    if (presetSel) presetSel.value = '';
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
      const rawPhotoUrl = $('dish-photo-url').value.trim();
      let photoUrl = rawPhotoUrl ? safeUrl(rawPhotoUrl, '') : '/assets/images/tchep.jpg';
      if (rawPhotoUrl && !photoUrl) {
        throw new Error('URL de photo invalide. Utilisez un chemin /assets/... ou une adresse https://.');
      }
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

  const QR_TRIO_IMAGES = [
    '/assets/images/tchep.jpg',
    '/assets/images/poulet.jpg',
    '/assets/images/brochettes.jpg',
  ];

  function loadImgForCanvas(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function drawCoverImage(ctx, img, x, y, w, h) {
    if (!img) return;
    const ir = img.width / img.height;
    const tr = w / h;
    let sx = 0, sy = 0, sw = img.width, sh = img.height;
    if (ir > tr) {
      sw = img.height * tr;
      sx = (img.width - sw) / 2;
    } else {
      sh = img.width / tr;
      sy = (img.height - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  async function downloadQrCardPng(cardData, filename) {
    showToast('Génération de la carte PNG HD…');
    const W = 900;
    const H = 1260;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Fond crème luxe
    ctx.fillStyle = '#FFFDF8';
    ctx.fillRect(0, 0, W, H);

    // Bandeau photo appétissant en haut
    const heroH = state.qr.photo === 'none' ? 270 : 410;
    ctx.fillStyle = '#141210';
    ctx.fillRect(0, 0, W, heroH);

    if (state.qr.photo === 'trio') {
      const imgs = await Promise.all(QR_TRIO_IMAGES.map(loadImgForCanvas));
      const colW = (W - 8) / 3;
      imgs.forEach((im, i) => {
        drawCoverImage(ctx, im, i * (colW + 4), 0, colW, heroH);
      });
    } else if (state.qr.photo && state.qr.photo !== 'none') {
      const im = await loadImgForCanvas(state.qr.photo);
      drawCoverImage(ctx, im, 0, 0, W, heroH);
    }

    // Dégradé sombre pour lisibilité parfaite du nom
    const grad = ctx.createLinearGradient(0, 0, 0, heroH);
    grad.addColorStop(0, 'rgba(20,18,16,0.22)');
    grad.addColorStop(0.5, 'rgba(20,18,16,0.52)');
    grad.addColorStop(1, 'rgba(20,18,16,0.95)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, heroH);

    // Filet doré sous le bandeau
    ctx.fillStyle = '#D49A1A';
    ctx.fillRect(0, heroH - 6, W, 6);

    // Monogramme PD
    const monoW = 86, monoH = 86;
    drawRoundRect(ctx, (W - monoW) / 2, heroH - 225, monoW, monoH, 22);
    ctx.fillStyle = '#141210';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#D49A1A';
    ctx.stroke();
    ctx.fillStyle = '#F5C95B';
    ctx.font = 'bold 34px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cardData.initials, W / 2, heroH - 225 + monoH / 2 + 2);

    // Nom & slogan de la boutique
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 54px Georgia, serif';
    ctx.fillText(state.restaurant.nom || 'Petit Dakar - Vridi', W / 2, heroH - 92);

    ctx.fillStyle = '#F5C95B';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText(state.restaurant.sousTitre || "Saveurs d'ici et d'ailleurs · Vridi, Abidjan", W / 2, heroH - 42);

    // Cadre doré du QR Code
    const qrBox = 450;
    const qrX = (W - qrBox) / 2;
    const qrY = heroH + 58;
    drawRoundRect(ctx, qrX - 18, qrY - 18, qrBox + 36, qrBox + 36, 28);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#D49A1A';
    ctx.stroke();

    const svgBlob = new Blob([cardData.svg], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    const qrImg = await loadImgForCanvas(svgUrl);
    if (qrImg) ctx.drawImage(qrImg, qrX, qrY, qrBox, qrBox);
    URL.revokeObjectURL(svgUrl);

    if (state.qr.centerLogo && state.qr.ecHigh) {
      const b = 78;
      drawRoundRect(ctx, (W - b) / 2, qrY + (qrBox - b) / 2, b, b, 18);
      ctx.fillStyle = '#141210';
      ctx.fill();
      ctx.lineWidth = 7;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#D49A1A';
      ctx.stroke();
      ctx.fillStyle = '#F5C95B';
      ctx.font = 'bold 30px Georgia, serif';
      ctx.fillText(cardData.initials, W / 2, qrY + qrBox / 2 + 2);
    }

    // Pastille Table N / Affiche
    const pillText = cardData.pillLabel.toUpperCase();
    ctx.font = 'bold 34px sans-serif';
    const pillW = Math.min(W - 120, Math.max(290, ctx.measureText(pillText).width + 96));
    const pillH = 74;
    const pillY = qrY + qrBox + 52;
    drawRoundRect(ctx, (W - pillW) / 2, pillY, pillW, pillH, 37);
    ctx.fillStyle = '#141210';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#D49A1A';
    ctx.stroke();
    ctx.fillStyle = '#F5C95B';
    ctx.fillText(pillText, W / 2, pillY + pillH / 2 + 2);

    // Appel à l'action
    ctx.fillStyle = '#141210';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText(cardData.ctaText, W / 2, pillY + pillH + 54);

    // Petits badges services
    const badges = ['SUR PLACE', 'À EMPORTER', 'RÉSERVER'];
    const gap = 16;
    ctx.font = 'bold 19px sans-serif';
    const widths = badges.map((t) => ctx.measureText(t).width + 38);
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * (badges.length - 1);
    let bx = (W - totalW) / 2;
    const by = pillY + pillH + 88;
    badges.forEach((t, i) => {
      drawRoundRect(ctx, bx, by, widths[i], 42, 21);
      ctx.fillStyle = '#FEF3C7';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#D49A1A';
      ctx.stroke();
      ctx.fillStyle = '#78350F';
      ctx.fillText(t, bx + widths[i] / 2, by + 22);
      bx += widths[i] + gap;
    });

    // Bandeau pied de carte (Téléphone + Horaires)
    const footH = 82;
    ctx.fillStyle = '#141210';
    ctx.fillRect(0, H - footH, W, footH);
    ctx.fillStyle = '#D49A1A';
    ctx.fillRect(0, H - footH, W, 5);
    ctx.fillStyle = '#F5C95B';
    ctx.font = 'bold 23px sans-serif';
    const tel = state.restaurant.telephone || '07 00 99 18 38';
    const horaires = state.restaurant.horaires || 'Petit-déj 7h–10h · Déj & Dîner dès 11h';
    ctx.fillText(`Tél. ${tel}   ·   ${horaires}`, W / 2, H - footH / 2 + 4);

    // Bordure or extérieure
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#D49A1A';
    ctx.strokeRect(5, 5, W - 10, H - 10);

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 800);
      showToast(`${filename} téléchargé !`);
    }, 'image/png');
  }

  function renderQrHeroMarkup(initials) {
    const sub = state.restaurant.sousTitre || "Saveurs d'ici et d'ailleurs · Vridi, Abidjan";
    let bgHtml = '';
    let extraClass = '';
    if (state.qr.photo === 'trio') {
      bgHtml = `<div class="qr-hero-trio">${QR_TRIO_IMAGES.map((u) => `<img src="${u}" alt="" loading="lazy" />`).join('')}</div>`;
    } else if (state.qr.photo && state.qr.photo !== 'none') {
      bgHtml = `<img src="${escapeHtml(state.qr.photo)}" alt="${escapeHtml(state.restaurant.nom)}" class="qr-hero-img" loading="lazy" />`;
    } else {
      extraClass = ' is-minimal';
    }
    return `
      <div class="qr-hero${extraClass}">
        ${bgHtml}
        <div class="qr-hero-overlay">
          <div class="qr-hero-monogram">${escapeHtml(initials)}</div>
          <h3 class="qr-hero-name">${escapeHtml(state.restaurant.nom)}</h3>
          <p class="qr-hero-sub">${escapeHtml(sub)}</p>
        </div>
      </div>
    `;
  }

  function renderQrCodes() {
    if (!window.QR) return;
    const slug = slugify(state.restaurant.nom);
    const initials = getInitials(state.restaurant.nom);
    const rawBase = (state.qr.baseUrl || window.location.origin).trim();
    const validBase = sanitizeHttpBaseUrl(rawBase, '');
    const base = validBase || sanitizeHttpBaseUrl(window.location.origin, 'https://www.petitdakar.app');
    const isInvalidBase = Boolean(rawBase && !validBase);
    const isFlyer = state.qr.cardType === 'flyer';
    const from = Math.max(1, Math.min(200, Math.min(state.qr.start, state.qr.end)));
    const to = Math.max(1, Math.min(200, Math.max(state.qr.start, state.qr.end)));
    const perPage = state.qr.layout === '2x2' ? 4 : 6;
    const ecLevel = state.qr.ecHigh ? 'H' : 'M';
    const showCenterLogo = Boolean(state.qr.centerLogo && state.qr.ecHigh);

    const startWrap = $('qr-range-start-wrap');
    const endWrap = $('qr-range-end-wrap');
    if (startWrap) startWrap.classList.toggle('hidden', isFlyer);
    if (endWrap) endWrap.classList.toggle('hidden', isFlyer);

    const items = isFlyer
      ? [
          {
            key: 'emporter',
            url: `${base}/?mode=emporter`,
            pillLabel: 'À Emporter',
            ctaText: 'Scannez pour commander à emporter sans attendre',
            fileKey: `affiche-${slug}-emporter`,
          },
          {
            key: 'reservation',
            url: `${base}/?mode=reservation`,
            pillLabel: 'Réserver une table',
            ctaText: 'Scannez pour réserver votre place en quelques secondes',
            fileKey: `affiche-${slug}-reservation`,
          },
        ]
      : Array.from({ length: to - from + 1 }, (_, i) => {
          const n = from + i;
          return {
            key: String(n),
            url: `${base}/?table=${n}`,
            pillLabel: `Table ${n}`,
            ctaText: 'Scannez pour voir le menu & commander',
            fileKey: `qr-${slug}-table-${n}`,
          };
        });

    const totalPages = Math.ceil(items.length / perPage);

    const alertEl = $('qr-domain-alert');
    if (alertEl) {
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base);
      alertEl.classList.remove('hidden');
      if (isInvalidBase) {
        alertEl.classList.remove('is-ok');
        alertEl.innerHTML =
          '<strong>URL invalide :</strong> utilisez uniquement une adresse <code>https://</code> valide (ex. <code>https://www.petitdakar.app</code>). Repli automatique sécurisé appliqué.';
      } else if (isLocal) {
        alertEl.classList.remove('is-ok');
        alertEl.innerHTML =
          '<strong>Attention :</strong> URL locale. Saisissez votre URL publique Vercel (<code>https://www.petitdakar.app</code>) avant d’imprimer.';
      } else {
        alertEl.classList.add('is-ok');
        alertEl.innerHTML = isFlyer
          ? `<strong>Affiches actives :</strong> liens directs vers <strong>À emporter</strong> et <strong>Réserver une table</strong> (WhatsApp <strong>${escapeHtml(state.restaurant.whatsapp)}</strong>).`
          : `<strong>QR Codes actifs :</strong> chaque scan ouvre directement <code>${escapeHtml(base)}/?table=N</code> (WhatsApp <strong>${escapeHtml(state.restaurant.whatsapp)}</strong>).`;
      }
    }

    $('qr-summary').textContent = isFlyer
      ? `2 affiches · 1 page A4 · Correction ${ecLevel}`
      : `${items.length} ${items.length > 1 ? 'tables' : 'table'} · ${totalPages} ${totalPages > 1 ? 'pages A4' : 'page A4'} · Correction ${ecLevel}`;

    const container = $('qr-pages-container');
    container.innerHTML = '';
    const cache = {};
    const tel = state.restaurant.telephone || '07 00 99 18 38';
    const horaires = state.restaurant.horaires || 'Petit-déj 7h–10h · Déj & Dîner dès 11h';

    for (let p = 0; p < totalPages; p++) {
      const chunk = items.slice(p * perPage, (p + 1) * perPage);
      const wrapper = document.createElement('div');
      wrapper.className = 'qr-page-wrapper';
      wrapper.innerHTML = isFlyer
        ? `<div class="qr-page-label print-hidden"><span>Affiches vitrine / comptoir — Format A4</span><span>À emporter &amp; Réservation</span></div>`
        : `<div class="qr-page-label print-hidden"><span>Page ${p + 1} sur ${totalPages} — Format A4 (${state.qr.layout === '2x2' ? '4 cartes' : '6 cartes'})</span><span>Tables ${chunk[0].key} à ${chunk[chunk.length - 1].key}</span></div>`;

      const sheet = document.createElement('div');
      sheet.className = `qr-sheet ${state.qr.cutGuides ? 'cut-guides' : ''}`;
      sheet.dataset.layout = state.qr.layout;

      for (const item of chunk) {
        let svgMarkup = '';
        let versionTag = '';
        try {
          const qr = window.QR.encodeBytes(item.url, ecLevel);
          svgMarkup = window.QR.toSvgString(qr, {
            id: `admin-${item.key}`,
            quiet: 3,
            fgColor: '#141210',
            bgColor: '#FFFFFF',
            label: `QR Code ${state.restaurant.nom} ${item.pillLabel}`,
          });
          versionTag = `v${qr.version} · ${ecLevel}`;
          cache[item.key] = { ...item, svg: svgMarkup, initials };
        } catch (err) {
          svgMarkup = `<p style="font-size:12px;color:#B91C1C;padding:8px;">${escapeHtml(err.message)}</p>`;
        }

        const card = document.createElement('article');
        card.className = 'qr-card is-luxury';
        card.innerHTML = `
          ${renderQrHeroMarkup(initials)}
          <div class="qr-card-body">
            <div class="qr-qr-frame">
              <div class="qr-svg-box">${svgMarkup}</div>
              ${showCenterLogo ? `<div class="qr-center-badge" aria-hidden="true">${escapeHtml(initials)}</div>` : ''}
            </div>
            <div class="qr-table-pill is-luxury">${escapeHtml(item.pillLabel)}</div>
            <p class="qr-cta-text">${escapeHtml(item.ctaText)}</p>
            <div class="qr-badges-row">
              <span class="qr-mini-pill">Sur place</span>
              <span class="qr-mini-pill">À emporter</span>
              <span class="qr-mini-pill">Réserver</span>
            </div>
            ${state.qr.showUrl ? `<p class="qr-card-url">${escapeHtml(item.url)}</p>` : ''}
          </div>
          <div class="qr-foot-strip">
            <span><strong>Tél.</strong> ${escapeHtml(tel)}</span>
            <span>·</span>
            <span>${escapeHtml(horaires)}</span>
          </div>
          <div class="qr-card-actions print-hidden">
            <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="qr-card-btn">Tester</a>
            <button type="button" class="qr-card-btn is-gold" data-qr-png="${escapeHtml(item.key)}">PNG HD</button>
            <button type="button" class="qr-card-btn" data-qr-dl="${escapeHtml(item.key)}">SVG</button>
            <button type="button" class="qr-card-btn" data-qr-copy="${escapeHtml(item.key)}">Lien</button>
            <span class="qr-version-tag tabular">${versionTag}</span>
          </div>
        `;
        sheet.appendChild(card);
      }

      wrapper.appendChild(sheet);
      container.appendChild(wrapper);
    }

    container.querySelectorAll('[data-qr-png]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = cache[btn.dataset.qrPng];
        if (entry) downloadQrCardPng(entry, `${entry.fileKey}.png`);
      });
    });

    container.querySelectorAll('[data-qr-dl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = cache[btn.dataset.qrDl];
        if (entry) {
          downloadSvg(entry.svg, `${entry.fileKey}.svg`);
          showToast(`SVG ${entry.pillLabel} téléchargé`);
        }
      });
    });

    container.querySelectorAll('[data-qr-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const entry = cache[btn.dataset.qrCopy];
        if (!entry) return;
        try {
          await navigator.clipboard.writeText(entry.url);
          showToast(`Lien ${entry.pillLabel} copié`);
        } catch {
          showToast(entry.url);
        }
      });
    });
  }

  function fillSettingsForm() {
    const r = state.restaurant;
    $('set-nom').value = r.nom || '';
    $('set-sous-titre').value = r.sousTitre || '';
    $('set-horaires').value = r.horaires || '';
    $('set-whatsapp').value = r.whatsapp || '+2250700991838';
    $('set-telephone').value = r.telephone || '07 00 99 18 38';
    $('set-couleur').value = r.couleur || '#C48A18';
    $('set-nb-tables').value = r.nb_tables || 20;
  }

  function fillQrControls() {
    $('qr-base-url').value = state.qr.baseUrl;
    $('qr-card-type').value = state.qr.cardType;
    $('qr-photo').value = state.qr.photo;
    $('qr-start').value = String(state.qr.start);
    $('qr-end').value = String(state.qr.end);
    $('qr-layout').value = state.qr.layout;
    $('qr-cut-guides').checked = state.qr.cutGuides;
    $('qr-center-logo').checked = state.qr.centerLogo;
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
    $('tab-reservations').classList.toggle('hidden', tab !== 'reservations');
    $('tab-menu').classList.toggle('hidden', tab !== 'menu');
    $('tab-qr').classList.toggle('hidden', tab !== 'qr');
    $('tab-settings').classList.toggle('hidden', tab !== 'settings');
    if (tab === 'orders') {
      state.unreadCount = 0;
      updateUnreadBadge();
    }
    if (tab === 'reservations') {
      state.resUnreadCount = 0;
      updateResUnreadBadge();
      renderReservations();
    }
    if (tab === 'dashboard') renderDashboard();
    if (tab === 'qr') renderQrCodes();
  }

  function bindDashboardEvents() {
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.addEventListener('click', () => switchTab(btn.dataset.tab))
    );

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
    document.querySelectorAll('[data-go-tab]').forEach((el) => {
      el.addEventListener('click', () => switchTab(el.dataset.goTab));
    });
    $('btn-open-zreport').addEventListener('click', openZReportModal);
    $('btn-zreport-copy').addEventListener('click', async () => {
      if (!state.lastZReportText) return;
      try {
        await navigator.clipboard.writeText(state.lastZReportText);
        showToast('Résumé copié !');
      } catch {
        showToast('Copie impossible sur cet appareil.');
      }
    });
    $('btn-zreport-print').addEventListener('click', () => {
      const html = $('zreport-content').innerHTML;
      printHtmlAsTicket(`<div style="font-family:var(--font-sans, sans-serif);font-size:12px;">${html}</div>`);
    });
    $('btn-print-ticket').addEventListener('click', () => {
      const html = $('ticket-modal').dataset.lastHtml || $('ticket-preview-content').innerHTML;
      printHtmlAsTicket(html);
    });
    $('btn-edit-goal').addEventListener('click', () => {
      const val = window.prompt('Objectif de chiffre d’affaires du jour (en FCFA) :', String(state.dailyGoal));
      if (val === null) return;
      const num = Math.max(10000, Math.round(Number(String(val).replace(/[^\d]/g, '')) || 0));
      if (!num) return;
      state.dailyGoal = num;
      try { localStorage.setItem(DAILY_GOAL_KEY, String(num)); } catch { /* ignore */ }
      renderDashboard();
      showToast(`Objectif fixé à ${formatFCFA(num)}`);
    });
    $('btn-export-csv').addEventListener('click', exportOrdersCsv);
    $('btn-dash-refresh').addEventListener('click', () => {
      loadOrders();
      loadReservations();
    });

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
        setTimeout(() => speakText('Alertes vocales activées.', { cancelPending: true }), 320);
        showToast('Alertes vocales activées');
      } else {
        if ('speechSynthesis' in window) {
          try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
        }
        showToast('Alertes vocales coupées');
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
        },
        { isTest: true }
      );
    });

    $('btn-test-res-notif').addEventListener('click', async () => {
      unlockAudio();
      if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch { /* ignore */ }
      }
      triggerNewReservationNotification(
        {
          id: 'test-res',
          numero_reservation: 205,
          client_nom: 'Awa Koné',
          telephone: '07 00 99 18 38',
          date_reservation: new Date().toISOString().slice(0, 10),
          heure_reservation: '19:30',
          nb_personnes: 4,
        },
        { isTest: true }
      );
    });

    $('btn-refresh-orders').addEventListener('click', () => loadOrders());
    const openKdsBtn = $('btn-open-kds');
    if (openKdsBtn) openKdsBtn.addEventListener('click', openKds);
    const closeKdsBtn = $('btn-close-kds');
    if (closeKdsBtn) closeKdsBtn.addEventListener('click', closeKds);
    const kdsRefreshBtn = $('btn-kds-refresh');
    if (kdsRefreshBtn) kdsRefreshBtn.addEventListener('click', () => loadOrders());
    const quickStockBtn = $('btn-quick-stock');
    if (quickStockBtn) {
      quickStockBtn.addEventListener('click', () => {
        switchTab('menu');
        const inp = $('admin-menu-search');
        if (inp) {
          inp.focus();
          inp.select();
        }
      });
    }
    $('btn-refresh-res').addEventListener('click', () => loadReservations());
    $('btn-clear-orders').addEventListener('click', () => {
      if (state.mode === 'supabase') return;
      requireDeletePin({
        title: 'Effacer l’historique local',
        summary: 'Action définitive : saisissez le code patronne pour effacer toutes les commandes locales.',
        confirmLabel: 'Tout effacer',
        onConfirm: () => {
          clearOrders();
          logDeleteAudit('Effacement local', 'Historique local complet');
          showToast('Historique local effacé');
          loadOrders();
        },
      });
    });

    $('delete-pin-form-modal').addEventListener('submit', handleDeletePinModalSubmit);
    $('delete-pin-form').addEventListener('submit', handleChangeDeletePinSubmit);

    $('admin-menu-search').addEventListener('input', (e) => {
      state.menuSearch = e.target.value;
      renderMenuManager();
    });
    $('admin-menu-cat').addEventListener('change', (e) => {
      state.menuCat = e.target.value;
      renderMenuManager();
    });
    $('admin-menu-unavail').addEventListener('change', (e) => {
      state.menuUnavailOnly = e.target.checked;
      renderMenuManager();
    });

    $('btn-new-dish').addEventListener('click', () => openDishModal(null));
    $('dish-form').addEventListener('submit', saveDishFromModal);
    document.querySelectorAll('[data-close]').forEach((b) =>
      b.addEventListener('click', () => {
        const target = $(b.dataset.close);
        if (target) {
          target.classList.remove('open');
          if (b.dataset.close === 'delete-pin-modal') pinGate.pendingAction = null;
        }
      })
    );
    ['dish-modal', 'zreport-modal', 'ticket-modal', 'delete-pin-modal'].forEach((id) => {
      const m = $(id);
      if (m) {
        m.addEventListener('click', (e) => {
          if (e.target === m) {
            m.classList.remove('open');
            if (id === 'delete-pin-modal') pinGate.pendingAction = null;
          }
        });
      }
    });

    $('dish-photo-preset').addEventListener('change', (e) => {
      if (e.target.value) $('dish-photo-url').value = e.target.value;
    });
    $('qr-base-url').addEventListener('input', (e) => { state.qr.baseUrl = e.target.value; renderQrCodes(); });
    $('qr-card-type').addEventListener('change', (e) => { state.qr.cardType = e.target.value; renderQrCodes(); });
    $('qr-photo').addEventListener('change', (e) => { state.qr.photo = e.target.value; renderQrCodes(); });
    $('qr-start').addEventListener('input', (e) => { state.qr.start = Number(e.target.value) || 1; renderQrCodes(); });
    $('qr-end').addEventListener('input', (e) => { state.qr.end = Number(e.target.value) || 20; renderQrCodes(); });
    $('qr-layout').addEventListener('change', (e) => { state.qr.layout = e.target.value; renderQrCodes(); });
    $('qr-cut-guides').addEventListener('change', (e) => { state.qr.cutGuides = e.target.checked; renderQrCodes(); });
    $('qr-center-logo').addEventListener('change', (e) => { state.qr.centerLogo = e.target.checked; renderQrCodes(); });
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
        showToast('Paramètres enregistrés & synchronisés');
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
      else if (key === KEYS.reservations) loadReservations({ notifyNew: true });
      else if (key === KEYS.restaurant && state.mode === 'local') {
        state.restaurant = getRestaurant();
        renderBrand();
        fillSettingsForm();
      } else if (key === KEYS.availability && state.mode === 'local') {
        renderMenuManager();
      }
    });

    document.addEventListener('pointerdown', unlockAudio, { once: true });
  }

  async function unlockDashboard() {
    $('admin-lock').classList.add('hidden');
    $('admin-protected').classList.remove('hidden');
    state.restaurant = getRestaurant();
    renderBrand();
    updateNotifButtonUi();
    updateUnreadBadge();
    updateResUnreadBadge();
    renderMenuManager();
    fillSettingsForm();
    fillQrControls();
    renderDeleteAudit();
    if (!dashboardBooted) {
      dashboardBooted = true;
      bindDashboardEvents();
    }
    await Promise.all([
      loadOrders({ notifyNew: false }),
      loadReservations({ notifyNew: false }),
    ]);

    if (state.mode === 'supabase') {
      if (!state.pollTimer) {
        state.pollTimer = setInterval(() => {
          loadOrders({ notifyNew: true });
          loadReservations({ notifyNew: true });
        }, 8000);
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
          () => {
            loadOrders({ notifyNew: false });
            loadReservations({ notifyNew: false });
          },
          (newRes) => {
            if (!state.knownResIds.has(newRes.id)) {
              state.knownResIds.add(newRes.id);
              state.reservations.unshift(newRes);
              state.resMode = 'supabase';
              triggerNewReservationNotification(newRes);
              renderReservations();
            }
          },
          state.resMode === 'supabase'
        );
      }
    }
  }

  /* ---- Sécurité des suppressions & annulations (Code Patronne SHA-256) ---- */
  function activeDeletePinHash() {
    const fallback = window.APP_CONFIG.deletePinHash || window.APP_CONFIG.adminAuthHash;
    try {
      return localStorage.getItem(DELETE_PIN_HASH_KEY) || fallback;
    } catch {
      return fallback;
    }
  }

  function getDeleteAudit() {
    try {
      const list = JSON.parse(localStorage.getItem(DELETE_AUDIT_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function logDeleteAudit(action, label) {
    try {
      const list = getDeleteAudit();
      list.unshift({
        at: new Date().toISOString(),
        action: String(action || 'Action'),
        label: String(label || ''),
      });
      localStorage.setItem(DELETE_AUDIT_KEY, JSON.stringify(list.slice(0, 30)));
    } catch {
      // ignorer si stockage bloqué
    }
    renderDeleteAudit();
  }

  function renderDeleteAudit() {
    const el = $('delete-audit-list');
    const badge = $('delete-pin-status-badge');
    if (badge) {
      let custom = false;
      try { custom = Boolean(localStorage.getItem(DELETE_PIN_HASH_KEY)); } catch { /* ignore */ }
      badge.textContent = custom ? 'Code personnalisé' : 'Code admin actif';
    }
    if (!el) return;
    const list = getDeleteAudit();
    if (!list.length) {
      el.innerHTML = `<p class="breakdown-empty">Aucune suppression ou annulation enregistrée sur cet appareil.</p>`;
      return;
    }
    el.innerHTML = list
      .map(
        (entry) => `
        <div class="audit-row">
          <div class="audit-row-main">
            <strong>${escapeHtml(entry.action)}</strong> — ${escapeHtml(entry.label)}
          </div>
          <div class="audit-row-meta tabular">${formatDateShort(entry.at)} à ${formatTime(entry.at)}</div>
        </div>
      `
      )
      .join('');
  }

  function requireDeletePin({ title, summary, confirmLabel, onConfirm }) {
    const modal = $('delete-pin-modal');
    if (!modal) return;
    pinGate.pendingAction = onConfirm;
    $('delete-pin-title').textContent = title || 'Code de sécurité requis';
    $('delete-pin-summary').textContent = summary || 'Saisissez le code secret pour confirmer cette action.';
    $('btn-delete-pin-confirm').textContent = confirmLabel || 'Autoriser';
    $('delete-pin-input').value = '';
    $('delete-pin-error').classList.add('hidden');
    modal.classList.add('open');
    setTimeout(() => {
      const inp = $('delete-pin-input');
      if (inp) inp.focus();
    }, 60);
  }

  async function handleDeletePinModalSubmit(e) {
    e.preventDefault();
    const errEl = $('delete-pin-error');
    const btn = $('btn-delete-pin-confirm');
    const inp = $('delete-pin-input');

    const now = Date.now();
    if (pinGate.lockedUntil > now) {
      const secs = Math.ceil((pinGate.lockedUntil - now) / 1000);
      showLockError('delete-pin-error', `Trop de tentatives. Patientez ${secs} s avant de réessayer.`);
      return;
    }

    const entered = (inp.value || '').trim();
    if (!entered) {
      showLockError('delete-pin-error', 'Veuillez saisir le code secret.');
      return;
    }

    errEl.classList.add('hidden');
    btn.disabled = true;
    const prevLabel = btn.textContent;
    btn.textContent = 'Vérification…';

    try {
      const hashed = await hashPin(entered);
      if (hashed !== activeDeletePinHash()) {
        pinGate.attempts += 1;
        inp.value = '';
        if (pinGate.attempts >= 5) {
          pinGate.lockedUntil = Date.now() + 30000;
          pinGate.attempts = 0;
          showLockError('delete-pin-error', '5 codes incorrects : verrouillé pendant 30 secondes.');
        } else {
          showLockError('delete-pin-error', `Code incorrect (${pinGate.attempts}/5).`);
        }
        inp.focus();
        return;
      }

      pinGate.attempts = 0;
      pinGate.lockedUntil = 0;
      const action = pinGate.pendingAction;
      pinGate.pendingAction = null;
      $('delete-pin-modal').classList.remove('open');
      inp.value = '';
      if (typeof action === 'function') {
        await action();
      }
    } catch (err) {
      showToast((err && err.message) || 'Action impossible.');
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  async function handleChangeDeletePinSubmit(e) {
    e.preventDefault();
    const errEl = $('sec-pin-error');
    errEl.classList.add('hidden');

    const currentPin = ($('sec-current-pin').value || '').trim();
    const nextPin = ($('sec-new-pin').value || '').trim();
    const confirmPin = ($('sec-confirm-pin').value || '').trim();

    if ((await hashPin(currentPin)) !== activeDeletePinHash()) {
      showLockError('sec-pin-error', 'Le code actuel est incorrect.');
      $('sec-current-pin').focus();
      return;
    }
    if (nextPin.length < 4 || nextPin.length > 12) {
      showLockError('sec-pin-error', 'Le nouveau code doit contenir entre 4 et 12 caractères.');
      $('sec-new-pin').focus();
      return;
    }
    if (nextPin !== confirmPin) {
      showLockError('sec-pin-error', 'La confirmation ne correspond pas au nouveau code.');
      $('sec-confirm-pin').focus();
      return;
    }

    const nextHash = await hashPin(nextPin);
    try {
      localStorage.setItem(DELETE_PIN_HASH_KEY, nextHash);
    } catch {
      showLockError('sec-pin-error', 'Stockage local bloqué sur cet appareil.');
      return;
    }
    $('delete-pin-form').reset();
    renderDeleteAudit();
    showToast('Nouveau code de suppression enregistré !');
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
