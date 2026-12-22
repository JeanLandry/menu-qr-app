/* ============================================================================
   Tableau de bord /admin — Petit Dakar - Vridi
   Commandes temps réel, disponibilité plats, QR Codes imprimables & paramètres
   ============================================================================ */

(() => {
  const {
    KEYS,
    formatFCFA,
    getRestaurant,
    saveRestaurant,
    applyTheme,
    getPlats,
    setPlatDisponible,
    getOrders,
    seedDemoOrderIfEmpty,
    updateOrderStatus,
    clearOrders,
    buildWhatsAppUrl,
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

  const state = {
    restaurant: getRestaurant(),
    activeTab: 'orders',
    statusFilter: 'all',
    lastKnownCount: 0,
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

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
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

  function renderBrand() {
    applyTheme(state.restaurant);
    $('admin-brand-mark').textContent = getInitials(state.restaurant.nom);
    $('admin-brand-name').textContent = `${state.restaurant.nom} · /admin`;
  }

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

  function renderOrders() {
    const orders = getOrders();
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

    const visible = orders.filter(
      (o) => state.statusFilter === 'all' || o.statut === state.statusFilter
    );

    const grid = $('orders-grid');
    if (visible.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1 / -1;">
        <p style="margin:0 0 6px;font-weight:700;color:var(--ink);">Aucune commande à afficher</p>
        <p style="margin:0;font-size:13px;">Ouvrez le menu client (<code>/?table=5</code>) et passez une commande pour la voir apparaître ici en direct.</p>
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

        return `
          <article class="order-card ${order.statut === 'en_attente' ? 'is-new' : ''}">
            <div class="order-top">
              <div>
                <div class="order-id tabular">Commande #${order.numero_commande} · Table ${order.table_num}</div>
                <div class="order-meta">Reçue à ${formatTime(order.created_at)}</div>
              </div>
              <span class="status-pill status-${order.statut}">${meta.label}</span>
            </div>

            <ul class="order-items">${itemsHtml}</ul>

            ${order.note_client ? `<p class="order-note">Note : ${escapeHtml(order.note_client)}</p>` : ''}

            <div class="order-total">
              <span>Total</span>
              <span class="tabular">${formatFCFA(order.total_fcfa)}</span>
            </div>

            <div class="order-actions">
              ${
                meta.next
                  ? `<button type="button" class="btn-status primary" data-next="${order.id}" data-status="${meta.next}">${meta.nextLabel}</button>`
                  : ''
              }
              <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn-status" style="text-align:center;">WhatsApp</a>
              ${
                order.statut !== 'annulee' && order.statut !== 'servie'
                  ? `<button type="button" class="btn-status danger" data-cancel="${order.id}" title="Annuler la commande">Annuler</button>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-next]').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateOrderStatus(btn.dataset.next, btn.dataset.status);
        showToast(`Statut mis à jour : ${STATUS_META[btn.dataset.status].label}`);
        renderOrders();
      });
    });

    grid.querySelectorAll('[data-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateOrderStatus(btn.dataset.cancel, 'annulee');
        showToast('Commande annulée');
        renderOrders();
      });
    });
  }

  function renderMenuManager() {
    const plats = getPlats();
    $('admin-menu-list').innerHTML = plats
      .map(
        (p) => `
        <div class="dish-admin-row">
          <div style="display:flex;align-items:center;gap:12px;min-width:0;">
            <img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.nom)}" class="dish-admin-thumb" />
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:14px;">${escapeHtml(p.nom)}</div>
              <div class="tabular" style="font-size:12.5px;color:var(--ink-muted);">${
                p.variantes
                  ? p.variantes.map((v) => `${v.label} : ${formatFCFA(v.prix_fcfa)}`).join(' · ')
                  : formatFCFA(p.prix_fcfa)
              }</div>
            </div>
          </div>
          <label class="toggle">
            <span>${p.disponible ? 'Disponible' : 'Épuisé'}</span>
            <input type="checkbox" ${p.disponible ? 'checked' : ''} data-toggle-plat="${p.id}" />
          </label>
        </div>
      `
      )
      .join('');

    $('admin-menu-list').querySelectorAll('[data-toggle-plat]').forEach((chk) => {
      chk.addEventListener('change', () => {
        setPlatDisponible(chk.dataset.togglePlat, chk.checked);
        showToast(chk.checked ? 'Plat remis en vente' : 'Plat marqué épuisé');
        renderMenuManager();
      });
    });
  }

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

    // Alerte importante si l'URL encodée pointe vers localhost (ne marchera pas sur un téléphone)
    const alertEl = $('qr-domain-alert');
    if (alertEl) {
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base);
      if (isLocal) {
        alertEl.classList.remove('hidden');
        alertEl.innerHTML =
          '<strong>Attention :</strong> l’URL actuelle est locale (<code>localhost</code>). Avant d’imprimer vos cartes pour les téléphones clients, saisissez votre URL publique Vercel (ex : <code>https://menu-qr-app.vercel.app</code>) dans le champ ci-dessous.';
      } else {
        alertEl.classList.remove('hidden');
        alertEl.classList.add('is-ok');
        alertEl.innerHTML =
          `<strong>QR Codes actifs :</strong> chaque scan ouvre directement <code>${escapeHtml(base)}/?table=N</code> et envoie les commandes vers WhatsApp <strong>${escapeHtml(state.restaurant.whatsapp)}</strong>.`;
      }
      if (isLocal) alertEl.classList.remove('is-ok');
    }

    $('qr-summary').textContent = `${tables.length} ${tables.length > 1 ? 'tables' : 'table'} · ${totalPages} ${totalPages > 1 ? 'pages A4' : 'page A4'} · Correction ${ecLevel}`;

    const container = $('qr-pages-container');
    container.innerHTML = '';
    const cache = {};

    for (let p = 0; p < totalPages; p++) {
      const chunk = tables.slice(p * perPage, (p + 1) * perPage);
      const wrapper = document.createElement('div');
      wrapper.className = 'qr-page-wrapper';

      const label = document.createElement('div');
      label.className = 'qr-page-label print-hidden';
      label.innerHTML = `<span>Page ${p + 1} sur ${totalPages} — Format A4 (${state.qr.layout === '2x2' ? '4 cartes' : '6 cartes'})</span><span>Tables ${chunk[0]} à ${chunk[chunk.length - 1]}</span>`;
      wrapper.appendChild(label);

      const sheet = document.createElement('div');
      sheet.className = `qr-sheet ${state.qr.cutGuides ? 'cut-guides' : ''}`;
      sheet.dataset.layout = state.qr.layout;

      for (const tableNum of chunk) {
        const menuUrl = `${base}/?table=${tableNum}`;
        const localTestUrl = menuUrl;
        let svgMarkup = '';
        let versionTag = '';
        try {
          const qr = window.QR.encodeBytes(menuUrl, ecLevel);
          svgMarkup = window.QR.toSvgString(qr, {
            id: `admin-t${tableNum}`,
            quiet: 4,
            fgColor: '#111827',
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
            <a href="${escapeHtml(localTestUrl)}" target="_blank" rel="noopener" class="qr-card-btn">Tester</a>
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
        const num = Number(btn.dataset.qrDl);
        const item = cache[num];
        if (!item) return;
        downloadSvg(item.svg, `qr-${slug}-table-${num}.svg`);
        showToast(`SVG Table ${num} téléchargé`);
      });
    });

    container.querySelectorAll('[data-qr-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const num = Number(btn.dataset.qrCopy);
        const item = cache[num];
        if (!item) return;
        try {
          await navigator.clipboard.writeText(item.url);
          showToast(`Lien Table ${num} copié`);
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
    if ($('set-horaires')) $('set-horaires').value = r.horaires || '';
    $('set-whatsapp').value = r.whatsapp || '+2250172134141';
    if ($('set-telephone')) $('set-telephone').value = r.telephone || '07 00 99 18 38';
    $('set-couleur').value = r.couleur || '#C48A18';
    $('set-nb-tables').value = r.nb_tables || 20;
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
    $('tab-orders').classList.toggle('hidden', tab !== 'orders');
    $('tab-menu').classList.toggle('hidden', tab !== 'menu');
    $('tab-qr').classList.toggle('hidden', tab !== 'qr');
    $('tab-settings').classList.toggle('hidden', tab !== 'settings');
    if (tab === 'qr') renderQrCodes();
  }

  function bindEvents() {
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.addEventListener('click', () => switchTab(btn.dataset.tab))
    );

    $('btn-clear-orders').addEventListener('click', () => {
      if (getOrders().length === 0) return;
      clearOrders();
      showToast('Historique effacé');
      renderOrders();
    });

    $('qr-base-url').addEventListener('input', (e) => {
      state.qr.baseUrl = e.target.value;
      renderQrCodes();
    });
    $('qr-start').addEventListener('input', (e) => {
      state.qr.start = Number(e.target.value) || 1;
      renderQrCodes();
    });
    $('qr-end').addEventListener('input', (e) => {
      state.qr.end = Number(e.target.value) || 20;
      renderQrCodes();
    });
    $('qr-layout').addEventListener('change', (e) => {
      state.qr.layout = e.target.value;
      renderQrCodes();
    });
    $('qr-cut-guides').addEventListener('change', (e) => {
      state.qr.cutGuides = e.target.checked;
      renderQrCodes();
    });
    $('qr-show-url').addEventListener('change', (e) => {
      state.qr.showUrl = e.target.checked;
      renderQrCodes();
    });
    $('qr-ec-high').addEventListener('change', (e) => {
      state.qr.ecHigh = e.target.checked;
      renderQrCodes();
    });
    $('btn-qr-print').addEventListener('click', () => window.print());

    $('settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      state.restaurant = saveRestaurant({
        nom: $('set-nom').value.trim(),
        sousTitre: $('set-sous-titre').value.trim(),
        horaires: $('set-horaires') ? $('set-horaires').value.trim() : state.restaurant.horaires,
        whatsapp: $('set-whatsapp').value.trim(),
        telephone: $('set-telephone') ? $('set-telephone').value.trim() : state.restaurant.telephone,
        couleur: $('set-couleur').value,
        nb_tables: Math.max(1, Math.min(200, Number($('set-nb-tables').value) || 20)),
      });
      state.qr.end = Math.min(state.restaurant.nb_tables, state.qr.end);
      renderBrand();
      fillQrControls();
      if (state.activeTab === 'qr') renderQrCodes();
      showToast('Paramètres enregistrés & synchronisés');
    });

    const lockBtn = $('btn-lock-admin');
    if (lockBtn) {
      lockBtn.addEventListener('click', lockAdmin);
    }

    const pinForm = $('pin-form');
    if (pinForm) {
      pinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cur = $('pin-current').value.trim();
        const next = $('pin-new').value.trim();
        if (next.length < 4) {
          showToast('Le nouveau code doit contenir au moins 4 caractères');
          return;
        }
        const curHash = await hashPin(cur);
        if (curHash !== getActivePinHash()) {
          showToast('Code actuel incorrect');
          return;
        }
        const nextHash = await hashPin(next);
        try {
          localStorage.setItem(PIN_HASH_STORAGE_KEY, nextHash);
          $('pin-current').value = '';
          $('pin-new').value = '';
          showToast('Code d’accès mis à jour');
        } catch {
          showToast('Impossible de sauvegarder le nouveau code');
        }
      });
    }

    subscribe(({ key }) => {
      if (key === KEYS.orders) {
        const count = getOrders().length;
        if (count > state.lastKnownCount) {
          showToast('Nouvelle commande reçue !');
        }
        state.lastKnownCount = count;
        renderOrders();
      } else if (key === KEYS.restaurant) {
        state.restaurant = getRestaurant();
        renderBrand();
        fillSettingsForm();
        if (state.activeTab === 'qr') renderQrCodes();
      } else if (key === KEYS.availability) {
        renderMenuManager();
      }
    });
  }

  /* ---- Sécurité / verrouillage /admin ---- */
  const AUTH_SESSION_KEY = 'mqr_pdv_admin_auth_v1';
  const PIN_HASH_STORAGE_KEY = 'mqr_pdv_admin_pin_hash_v1';
  const FAILS_KEY = 'mqr_pdv_admin_fails_v1';
  const LOCK_UNTIL_KEY = 'mqr_pdv_admin_lock_until_v1';
  let dashboardBooted = false;

  async function hashPin(pin) {
    const data = new TextEncoder().encode(`mqr-pdv-${String(pin).trim()}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  function getActivePinHash() {
    try {
      return localStorage.getItem(PIN_HASH_STORAGE_KEY) || window.APP_CONFIG.adminAuthHash;
    } catch {
      return window.APP_CONFIG.adminAuthHash;
    }
  }

  function unlockAdmin() {
    try {
      sessionStorage.setItem(AUTH_SESSION_KEY, 'ok');
      sessionStorage.removeItem(FAILS_KEY);
      sessionStorage.removeItem(LOCK_UNTIL_KEY);
    } catch {
      // ignorer
    }
    $('admin-lock').classList.add('hidden');
    $('admin-protected').classList.remove('hidden');
    if (!dashboardBooted) {
      dashboardBooted = true;
      seedDemoOrderIfEmpty();
      state.lastKnownCount = getOrders().length;
      renderBrand();
      renderOrders();
      renderMenuManager();
      fillSettingsForm();
      fillQrControls();
      bindEvents();
    }
  }

  function lockAdmin() {
    try {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
    } catch {
      // ignorer
    }
    $('admin-protected').classList.add('hidden');
    $('admin-lock').classList.remove('hidden');
    $('lock-pin').value = '';
    $('lock-error').classList.add('hidden');
    $('lock-pin').focus();
  }

  function setupAuthGate() {
    try {
      if (sessionStorage.getItem(AUTH_SESSION_KEY) === 'ok') {
        unlockAdmin();
        return;
      }
    } catch {
      // ignorer
    }

    const form = $('lock-form');
    const pinInput = $('lock-pin');
    const errEl = $('lock-error');

    const showErr = (msg) => {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.classList.add('hidden');

      const lockUntil = Number(sessionStorage.getItem(LOCK_UNTIL_KEY) || 0);
      if (lockUntil > Date.now()) {
        const secs = Math.ceil((lockUntil - Date.now()) / 1000);
        showErr(`Trop d’essais. Réessayez dans ${secs} s.`);
        return;
      }

      if (!window.crypto || !crypto.subtle) {
        showErr('Navigateur non compatible (HTTPS requis).');
        return;
      }

      const entered = pinInput.value.trim();
      const enteredHash = await hashPin(entered);
      if (enteredHash === getActivePinHash()) {
        unlockAdmin();
        return;
      }

      const fails = Number(sessionStorage.getItem(FAILS_KEY) || 0) + 1;
      sessionStorage.setItem(FAILS_KEY, String(fails));
      pinInput.value = '';
      if (fails >= 5) {
        sessionStorage.setItem(LOCK_UNTIL_KEY, String(Date.now() + 15000));
        sessionStorage.setItem(FAILS_KEY, '0');
        showErr('5 essais incorrects. Patientez 15 secondes.');
      } else {
        showErr(`Code incorrect (${fails}/5).`);
      }
    });
  }

  setupAuthGate();
})();
