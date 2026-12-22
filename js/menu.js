/* ============================================================================
   Menu QR + WhatsApp — Logique client mobile-first
   ============================================================================ */

(() => {
  const {
    formatFCFA,
    getRestaurant,
    applyTheme,
    getPlats,
    seedDemoOrderIfEmpty,
    createOrder,
    buildWhatsAppUrl,
    subscribe,
  } = window.AppStore;

  const CART_KEY_PREFIX = 'mqr_cart_table_';

  const state = {
    restaurant: getRestaurant(),
    plats: getPlats(),
    tableNum: 1,
    activeCategory: 'all',
    searchQuery: '',
    cart: {}, // { [platId]: quantite }
    noteClient: '',
    lastOrder: null,
    lastWhatsAppUrl: '',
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

  let toastTimer = null;
  function showToast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // 1. Lire ?table=X dans l'URL
  function parseTableFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const raw = Number(params.get('table'));
    const maxTables = Number(state.restaurant.nb_tables) || 20;
    if (Number.isInteger(raw) && raw >= 1 && raw <= maxTables) {
      return raw;
    }
    return 1;
  }

  function setTableNumber(num) {
    const maxTables = Number(state.restaurant.nb_tables) || 20;
    const valid = Math.max(1, Math.min(maxTables, Number(num) || 1));
    state.tableNum = valid;
    loadCart();

    const url = new URL(window.location.href);
    url.searchParams.set('table', String(valid));
    window.history.replaceState({}, '', url.toString());

    renderHeader();
    renderCartBar();
  }

  function cartStorageKey() {
    return `${CART_KEY_PREFIX}${state.tableNum}`;
  }

  function loadCart() {
    try {
      const saved = JSON.parse(localStorage.getItem(cartStorageKey()) || '{}');
      state.cart = saved && typeof saved === 'object' ? saved : {};
    } catch {
      state.cart = {};
    }
  }

  function saveCart() {
    try {
      localStorage.setItem(cartStorageKey(), JSON.stringify(state.cart));
    } catch {
      // ignorer si stockage bloqué
    }
  }

  function getCartItems() {
    const byId = Object.fromEntries(state.plats.map((p) => [p.id, p]));
    const items = [];
    for (const [id, qty] of Object.entries(state.cart)) {
      const plat = byId[id];
      if (!plat || !plat.disponible || qty <= 0) continue;
      items.push({ ...plat, quantite: qty });
    }
    return items;
  }

  function getCartTotals() {
    const items = getCartItems();
    return {
      items,
      count: items.reduce((s, i) => s + i.quantite, 0),
      total: items.reduce((s, i) => s + i.prix_fcfa * i.quantite, 0),
    };
  }

  function changeQty(platId, delta) {
    const plat = state.plats.find((p) => p.id === platId);
    if (!plat || !plat.disponible) return;
    const next = Math.max(0, (state.cart[platId] || 0) + delta);
    if (next === 0) {
      delete state.cart[platId];
    } else {
      state.cart[platId] = Math.min(50, next);
    }
    saveCart();
    renderMenu();
    renderCartBar();
    if ($('cart-modal').classList.contains('open')) {
      renderCartModal();
    }
    if (delta > 0 && next === 1) {
      showToast(`${plat.nom} ajouté`);
    }
  }

  function renderHeader() {
    applyTheme(state.restaurant);
    document.title = `${state.restaurant.nom} — Table ${state.tableNum}`;
    $('brand-mark').textContent = getInitials(state.restaurant.nom);
    $('brand-name').textContent = state.restaurant.nom;
    $('brand-sub').textContent = state.restaurant.sousTitre || 'Commandez depuis votre table';
    $('table-badge-label').textContent = `Table ${state.tableNum}`;
  }

  function renderCategories() {
    const nav = $('category-filters');
    const categories = window.APP_CONFIG.categories;
    const allChip = `<button type="button" class="cat-chip ${state.activeCategory === 'all' ? 'active' : ''}" data-cat="all">Tout</button>`;
    const catChips = categories
      .map(
        (cat) =>
          `<button type="button" class="cat-chip ${state.activeCategory === cat.id ? 'active' : ''}" data-cat="${cat.id}">${escapeHtml(cat.nom)}</button>`
      )
      .join('');
    nav.innerHTML = allChip + catChips;

    nav.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeCategory = btn.dataset.cat;
        renderCategories();
        renderMenu();
        btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      });
    });
  }

  function renderMenu() {
    const container = $('menu-content');
    const query = state.searchQuery.trim().toLowerCase();

    const filteredCategories = window.APP_CONFIG.categories.filter(
      (c) => state.activeCategory === 'all' || c.id === state.activeCategory
    );

    const sectionsHtml = filteredCategories
      .map((cat) => {
        const dishes = state.plats.filter((p) => {
          if (p.categorie_id !== cat.id) return false;
          if (!query) return true;
          return (
            p.nom.toLowerCase().includes(query) ||
            (p.description || '').toLowerCase().includes(query)
          );
        });
        if (dishes.length === 0) return '';

        const cardsHtml = dishes
          .map((dish) => {
            const qty = dish.disponible ? state.cart[dish.id] || 0 : 0;
            const actionHtml = !dish.disponible
              ? `<button type="button" class="btn-add" disabled>Épuisé</button>`
              : qty === 0
              ? `<button type="button" class="btn-add" data-add="${dish.id}">+ Ajouter</button>`
              : `<div class="stepper" role="group" aria-label="Quantité pour ${escapeHtml(dish.nom)}">
                   <button type="button" data-dec="${dish.id}" aria-label="Retirer">−</button>
                   <span class="tabular">${qty}</span>
                   <button type="button" data-inc="${dish.id}" aria-label="Ajouter">+</button>
                 </div>`;

            return `
              <article class="dish-card ${dish.disponible ? '' : 'unavailable'}">
                <div class="dish-photo">
                  <img src="${escapeHtml(dish.photo_url)}" alt="${escapeHtml(dish.nom)}" loading="lazy" />
                  ${dish.badge && dish.disponible ? `<span class="dish-tag">${escapeHtml(dish.badge)}</span>` : ''}
                  ${!dish.disponible ? `<span class="dish-tag">Indisponible</span>` : ''}
                </div>
                <div class="dish-body">
                  <div>
                    <h3 class="dish-name">${escapeHtml(dish.nom)}</h3>
                    <p class="dish-desc">${escapeHtml(dish.description || '')}</p>
                  </div>
                  <div class="dish-footer">
                    <span class="dish-price tabular">${formatFCFA(dish.prix_fcfa)}</span>
                    ${actionHtml}
                  </div>
                </div>
              </article>
            `;
          })
          .join('');

        return `
          <section aria-labelledby="heading-${cat.id}">
            <div class="section-heading">
              <h2 id="heading-${cat.id}" class="section-title">${escapeHtml(cat.nom)}</h2>
              <span class="section-count tabular">${dishes.length} ${dishes.length > 1 ? 'plats' : 'plat'}</span>
            </div>
            <div class="dish-grid">${cardsHtml}</div>
          </section>
        `;
      })
      .filter(Boolean)
      .join('');

    container.innerHTML =
      sectionsHtml ||
      `<div class="empty-state">
         <p style="margin:0 0 8px;font-weight:700;color:var(--ink)">Aucun plat trouvé</p>
         <p style="margin:0;font-size:13px">Essayez un autre mot-clé ou changez de catégorie.</p>
       </div>`;

    container.querySelectorAll('[data-add]').forEach((b) =>
      b.addEventListener('click', () => changeQty(b.dataset.add, 1))
    );
    container.querySelectorAll('[data-inc]').forEach((b) =>
      b.addEventListener('click', () => changeQty(b.dataset.inc, 1))
    );
    container.querySelectorAll('[data-dec]').forEach((b) =>
      b.addEventListener('click', () => changeQty(b.dataset.dec, -1))
    );
  }

  function renderCartBar() {
    const { count, total } = getCartTotals();
    const bar = $('cart-bar');
    const orderBtn = $('btn-bar-order');

    $('cart-count').textContent = String(count);
    $('cart-total').textContent = formatFCFA(total);
    $('cart-label').textContent =
      count === 0 ? `Table ${state.tableNum} · Panier vide` : `Table ${state.tableNum} · Voir le panier`;

    bar.classList.toggle('empty', count === 0);
    orderBtn.disabled = count === 0;
  }

  function openModal(id) {
    $(id).classList.add('open');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(id) {
    $(id).classList.remove('open');
    if (!document.querySelector('.modal-backdrop.open')) {
      document.body.style.overflow = '';
    }
  }

  function renderCartModal() {
    const { items, total } = getCartTotals();
    $('cart-modal-title').textContent = `Votre commande · Table ${state.tableNum}`;
    $('cart-modal-total').textContent = formatFCFA(total);

    if (items.length === 0) {
      $('cart-modal-items').innerHTML = `<p style="margin:12px 0;text-align:center;color:var(--ink-muted)">Votre panier est vide.</p>`;
      $('btn-confirm-order').disabled = true;
      return;
    }

    $('btn-confirm-order').disabled = false;
    $('cart-modal-items').innerHTML = items
      .map(
        (item) => `
        <div class="cart-item-row">
          <div class="cart-item-info">
            <p class="cart-item-name">${escapeHtml(item.nom)}</p>
            <p class="cart-item-price tabular">${formatFCFA(item.prix_fcfa)} × ${item.quantite} = <strong>${formatFCFA(item.prix_fcfa * item.quantite)}</strong></p>
          </div>
          <div class="stepper">
            <button type="button" data-modal-dec="${item.id}" aria-label="Retirer">−</button>
            <span class="tabular">${item.quantite}</span>
            <button type="button" data-modal-inc="${item.id}" aria-label="Ajouter">+</button>
          </div>
        </div>
      `
      )
      .join('');

    $('cart-modal-items').querySelectorAll('[data-modal-inc]').forEach((b) =>
      b.addEventListener('click', () => changeQty(b.dataset.modalInc, 1))
    );
    $('cart-modal-items').querySelectorAll('[data-modal-dec]').forEach((b) =>
      b.addEventListener('click', () => changeQty(b.dataset.modalDec, -1))
    );
  }

  function renderTablePicker() {
    const maxTables = Number(state.restaurant.nb_tables) || 20;
    const grid = $('table-picker-grid');
    grid.innerHTML = Array.from({ length: maxTables }, (_, i) => i + 1)
      .map(
        (n) =>
          `<button type="button" class="table-option tabular ${n === state.tableNum ? 'active' : ''}" data-pick-table="${n}">${n}</button>`
      )
      .join('');

    grid.querySelectorAll('[data-pick-table]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setTableNumber(Number(btn.dataset.pickTable));
        closeModal('table-modal');
        showToast(`Table ${state.tableNum} sélectionnée`);
      });
    });
  }

  async function submitOrder() {
    const { items } = getCartTotals();
    if (items.length === 0) return;

    const btn = $('btn-confirm-order');
    btn.disabled = true;
    const originalLabel = btn.innerHTML;
    btn.textContent = 'Enregistrement…';

    try {
      const order = await createOrder({
        tableNum: state.tableNum,
        items,
        noteClient: $('order-note').value,
      });

      const waUrl = buildWhatsAppUrl(order, state.restaurant);
      state.lastOrder = order;
      state.lastWhatsAppUrl = waUrl;

      // Vider le panier
      state.cart = {};
      saveCart();
      $('order-note').value = '';
      renderMenu();
      renderCartBar();
      closeModal('cart-modal');

      // Afficher la confirmation + lien WhatsApp
      $('confirm-order-num').textContent = `Commande #${order.numero_commande} · Table ${order.table_num}`;
      $('confirm-order-total').textContent = formatFCFA(order.total_fcfa);
      $('confirm-wa-link').href = waUrl;
      openModal('confirm-modal');

      // Ouvrir WhatsApp automatiquement (dans un nouvel onglet)
      window.open(waUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err.message || 'Impossible d’enregistrer la commande');
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalLabel;
    }
  }

  // Événements UI
  function bindEvents() {
    $('btn-table-badge').addEventListener('click', () => {
      renderTablePicker();
      openModal('table-modal');
    });

    $('search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderMenu();
    });

    $('btn-open-cart').addEventListener('click', () => {
      renderCartModal();
      openModal('cart-modal');
    });

    $('btn-bar-order').addEventListener('click', () => {
      renderCartModal();
      openModal('cart-modal');
    });

    $('btn-confirm-order').addEventListener('click', submitOrder);

    // Fermer modales
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach((m) => closeModal(m.id));
      }
    });

    // Synchronisation temps réel depuis /admin (disponibilité plat, couleur, WhatsApp)
    subscribe(() => {
      state.restaurant = getRestaurant();
      state.plats = getPlats();
      renderHeader();
      renderMenu();
      renderCartBar();
    });
  }

  // Initialisation
  seedDemoOrderIfEmpty();
  state.tableNum = parseTableFromUrl();
  loadCart();
  renderHeader();
  renderCategories();
  renderMenu();
  renderCartBar();
  bindEvents();
})();
