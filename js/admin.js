/* ============================================================================
   Tableau de bord /admin — Suivi commandes temps réel, plats & paramètres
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
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
    }[ch]));
  }

  function getInitials(name) {
    const stop = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'd', 'l', 'et', 'au', 'aux']);
    const parts = (name || 'R')
      .trim()
      .split(/[\s']+/)
      .filter((p) => p && !stop.has(p.toLowerCase()));
    const list = parts.length ? parts : (name || 'R').trim().split(/\s+/).filter(Boolean);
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
              <div class="tabular" style="font-size:12.5px;color:var(--ink-muted);">${formatFCFA(p.prix_fcfa)}</div>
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

  function fillSettingsForm() {
    const r = state.restaurant;
    $('set-nom').value = r.nom || '';
    $('set-sous-titre').value = r.sousTitre || '';
    $('set-whatsapp').value = r.whatsapp || '';
    $('set-couleur').value = r.couleur || '#C2591A';
    $('set-nb-tables').value = r.nb_tables || 20;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.admin-tab').forEach((btn) =>
      btn.classList.toggle('active', btn.dataset.tab === tab)
    );
    $('tab-orders').classList.toggle('hidden', tab !== 'orders');
    $('tab-menu').classList.toggle('hidden', tab !== 'menu');
    $('tab-settings').classList.toggle('hidden', tab !== 'settings');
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

    $('settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      state.restaurant = saveRestaurant({
        nom: $('set-nom').value.trim(),
        sousTitre: $('set-sous-titre').value.trim(),
        whatsapp: $('set-whatsapp').value.trim(),
        couleur: $('set-couleur').value,
        nb_tables: Math.max(1, Math.min(200, Number($('set-nb-tables').value) || 20)),
      });
      renderBrand();
      showToast('Paramètres enregistrés & synchronisés');
    });

    // Mise à jour temps réel lorsqu'une commande arrive depuis /?table=X
    subscribe(({ key }) => {
      if (key === KEYS.orders) {
        const count = getOrders().length;
        if (count > state.lastKnownCount) {
          showToast('🔔 Nouvelle commande reçue !');
        }
        state.lastKnownCount = count;
        renderOrders();
      } else if (key === KEYS.restaurant) {
        state.restaurant = getRestaurant();
        renderBrand();
        fillSettingsForm();
      } else if (key === KEYS.availability) {
        renderMenuManager();
      }
    });
  }

  // Init
  seedDemoOrderIfEmpty();
  state.lastKnownCount = getOrders().length;
  renderBrand();
  renderOrders();
  renderMenuManager();
  fillSettingsForm();
  bindEvents();
})();
