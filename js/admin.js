/* ============================================================================
   Tableau de bord /admin — Petit Dakar - Vridi
   Connecté à Supabase (Auth Email/Mot de passe, Commandes live, CRUD Plats &
   Prix + upload photo Storage, QR Codes imprimables & Paramètres).
   Fallback local sécurisé par code privé tant que le SQL n'est pas exécuté.
   ============================================================================ */

(() => {
  const {
    KEYS,
    isRemoteReady,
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
    updateOrderStatusRemote,
    deleteOrderRemote,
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

  const LOCAL_AUTH_KEY = 'mqr_pdv_admin_auth_v1';
  const PIN_HASH_KEY = 'mqr_pdv_admin_pin_hash_v1';

  const state = {
    mode: 'local', // 'supabase' | 'local'
    restaurant: getRestaurant(),
    orders: [],
    activeTab: 'orders',
    statusFilter: 'all',
    lastKnownCount: 0,
    pollTimer: null,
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
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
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
    $('admin-brand-name').textContent = `${state.restaurant.nom} · Privé`;

    const badge = $('admin-sync-badge');
    const label = $('admin-sync-label');
    if (state.mode === 'supabase') {
      badge.style.background = '#DCFCE7';
      badge.style.color = '#15803D';
      label.textContent = 'Supabase en direct';
      $('btn-clear-orders').classList.add('hidden');
      $('btn-new-dish').disabled = false;
      $('admin-menu-notice').classList.add('hidden');
    } else {
      badge.style.background = '#FEF3C7';
      badge.style.color = '#92400E';
      label.textContent = 'En attente SQL';
      $('btn-clear-orders').classList.remove('hidden');
      $('btn-new-dish').disabled = true;
      const notice = $('admin-menu-notice');
      notice.classList.remove('hidden');
      notice.innerHTML =
        '<strong>Mode local :</strong> exécutez <code>supabase/setup_complet_petit_dakar.sql</code> une seule fois dans Supabase → SQL Editor pour activer l’ajout/modification de plats, l’import de photos et la synchro multi-téléphones.';
    }
  }

  /* ---- Commandes ---- */
  async function loadOrders({ notifyNew = false } = {}) {
    if (state.mode === 'supabase') {
      try {
        const list = await fetchAdminOrders();
        if (notifyNew && list.length > state.lastKnownCount) {
          showToast('Nouvelle commande reçue !');
        }
        state.orders = list;
        state.lastKnownCount = list.length;
      } catch (err) {
        showToast(err.message);
      }
    } else {
      state.orders = getOrders();
      state.lastKnownCount = state.orders.length;
    }
    renderOrders();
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

  function bindDashboardEvents() {
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.addEventListener('click', () => switchTab(btn.dataset.tab))
    );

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
      if (state.mode === 'supabase') await signOut();
      try { sessionStorage.removeItem(LOCAL_AUTH_KEY); } catch { /* ignore */ }
      $('admin-protected').classList.add('hidden');
      $('admin-lock').classList.remove('hidden');
    });

    subscribe(({ key }) => {
      if (state.mode !== 'local') return;
      if (key === KEYS.orders) loadOrders({ notifyNew: true });
      else if (key === KEYS.restaurant) {
        state.restaurant = getRestaurant();
        renderBrand();
        fillSettingsForm();
      } else if (key === KEYS.availability) renderMenuManager();
    });
  }

  function unlockDashboard() {
    $('admin-lock').classList.add('hidden');
    $('admin-protected').classList.remove('hidden');
    state.restaurant = getRestaurant();
    renderBrand();
    renderMenuManager();
    fillSettingsForm();
    fillQrControls();
    if (!dashboardBooted) {
      dashboardBooted = true;
      bindDashboardEvents();
    }
    loadOrders();
    if (state.mode === 'supabase' && !state.pollTimer) {
      state.pollTimer = setInterval(() => loadOrders({ notifyNew: true }), 12000);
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
      // Tables Supabase prêtes -> connexion Email + Mot de passe obligatoire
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
      // SQL non encore exécuté -> mode local sécurisé par code privé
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
