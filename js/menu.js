/* ============================================================================
   Petit Dakar - Vridi — Menu QR + WhatsApp (Logique client mobile-first)
   - Détecte ?table=X, ?t=X ou /m/:slug/:table automatiquement
   - Supporte les variantes (portions / tailles) et l'accompagnement offert
   - Enregistre dans /admin et ouvre WhatsApp (+225 0700991838)
   ============================================================================ */

(() => {
  const {
    formatFCFA,
    safeUrl,
    getRestaurant,
    getCategories,
    loadRemoteMenu,
    applyTheme,
    getPlats,
    seedDemoOrderIfEmpty,
    createOrder,
    buildWhatsAppUrl,
    createReservation,
    buildReservationWhatsAppUrl,
    subscribe,
  } = window.AppStore;

  const CART_KEY_PREFIX = 'mqr_pdv_cart_table_';
  const CLIENT_NAME_KEY = 'mqr_pdv_client_name_v1';
  const CLIENT_PHONE_KEY = 'mqr_pdv_client_phone_v1';
  const ORDER_MODE_KEY = 'mqr_pdv_order_mode_v1';
  const PICKUP_TIME_KEY = 'mqr_pdv_pickup_time_v1';
  const WELCOMED_SESSION_KEY = 'mqr_pdv_welcomed_v1';
  const LAST_ORDERS_KEY = 'mqr_pdv_last_orders_v1';

  const safeLsGet = (key, fallback = '') => {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
  };
  const safeLsSet = (key, val) => {
    try { localStorage.setItem(key, val); } catch { /* ignorer si stockage bloqué */ }
  };

  function getLastSavedOrder() {
    try {
      const list = JSON.parse(localStorage.getItem(LAST_ORDERS_KEY) || '[]');
      return Array.isArray(list) && list.length ? list[0] : null;
    } catch {
      return null;
    }
  }

  function rememberOrder(order) {
    try {
      const prev = JSON.parse(localStorage.getItem(LAST_ORDERS_KEY) || '[]');
      const items = (order.items_json || []).map((it) => ({
        plat_id: it.plat_id,
        variant_id: it.variant_id || null,
        side: it.side || '',
        nom: it.nom,
        quantite: Number(it.quantite) || 1,
      }));
      if (!items.length) return;
      const entry = { at: new Date().toISOString(), total_fcfa: order.total_fcfa, items };
      const next = [entry, ...(Array.isArray(prev) ? prev : [])].slice(0, 3);
      localStorage.setItem(LAST_ORDERS_KEY, JSON.stringify(next));
    } catch {
      // ignorer si stockage bloqué
    }
  }

  function getAbidjanHour() {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Abidjan',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date());
      return Number(parts.find((p) => p.type === 'hour')?.value ?? 12);
    } catch {
      return new Date().getHours();
    }
  }

  function isRestaurantOpenNow() {
    const h = getAbidjanHour();
    return h >= 7 && h < 23;
  }

  function defaultTodayIso() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function defaultRoundedTime(offsetMinutes = 30) {
    const d = new Date(Date.now() + offsetMinutes * 60000);
    const mins = Math.ceil(d.getMinutes() / 15) * 15;
    d.setMinutes(mins, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  const state = {
    restaurant: getRestaurant(),
    plats: getPlats(),
    tableNum: 1,
    tableLocked: false,
    welcomeMode: 'table', // 'table' | 'emporter' | 'reservation'
    orderMode: safeLsGet(ORDER_MODE_KEY) === 'emporter' ? 'emporter' : 'table',
    clientName: safeLsGet(CLIENT_NAME_KEY, ''),
    phone: safeLsGet(CLIENT_PHONE_KEY, ''),
    pickupTime: safeLsGet(PICKUP_TIME_KEY, ''),
    activeCategory: 'all',
    activeLot: 'all',
    expandedLots: new Set(),
    searchQuery: '',
    selectedVariant: {}, // { [platId]: variantId }
    selectedSide: {},    // { [platId]: 'Alloco' | ... }
    cart: {},            // { [cartKey]: { platId, variantId, side, quantite } }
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
    const stop = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'd', 'l', 'et', 'au', 'aux', 'vridi']);
    const parts = (name || 'PD')
      .trim()
      .split(/[\s'\-–]+/)
      .filter((p) => p && !stop.has(p.toLowerCase()));
    const list = parts.length ? parts : (name || 'PD').trim().split(/[\s\-]+/).filter(Boolean);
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

  // 1. Lire le numéro de table depuis ?table=X, ?t=X ou /m/:slug/:table
  function parseTableFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const maxTables = Number(state.restaurant.nb_tables) || 20;

    let raw = Number(params.get('table') || params.get('t'));
    if (!raw) {
      const m = window.location.pathname.match(/\/m\/[^/]+\/(\d+)\/?$/);
      if (m) raw = Number(m[1]);
    }
    if (Number.isInteger(raw) && raw >= 1 && raw <= maxTables) {
      state.tableLocked = true;
      return raw;
    }
    state.tableLocked = false;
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
    return state.orderMode === 'emporter'
      ? `${CART_KEY_PREFIX}emporter`
      : `${CART_KEY_PREFIX}${state.tableNum}`;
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

  function getActiveVariant(dish) {
    if (!dish.variantes || dish.variantes.length === 0) return null;
    const chosenId = state.selectedVariant[dish.id];
    return dish.variantes.find((v) => v.id === chosenId) || dish.variantes[0];
  }

  function getActiveSide(dish) {
    if (!dish.accompagnementOffert) return '';
    const sides = window.APP_CONFIG.accompagnementsOfferts || [];
    return state.selectedSide[dish.id] || sides[0] || '';
  }

  function buildCartKey(platId, variantId, side) {
    return `${platId}::${variantId || 'std'}::${side || ''}`;
  }

  function resolveCartEntry(entry) {
    const dish = state.plats.find((p) => p.id === entry.platId);
    if (!dish || !dish.disponible || entry.quantite <= 0) return null;

    let variant = null;
    let prix = dish.prix_fcfa;
    if (dish.variantes && dish.variantes.length > 0) {
      variant = dish.variantes.find((v) => v.id === entry.variantId) || dish.variantes[0];
      prix = variant.prix_fcfa;
    }

    const details = [];
    if (variant) details.push(variant.label);
    if (entry.side) details.push(entry.side);
    const displayName = details.length ? `${dish.nom} (${details.join(' · ')})` : dish.nom;

    return {
      key: buildCartKey(dish.id, variant ? variant.id : null, entry.side || ''),
      plat_id: dish.id,
      variant_id: variant ? variant.id : null,
      side: entry.side || null,
      nom: dish.nom,
      displayName,
      prix_fcfa: prix,
      quantite: entry.quantite,
    };
  }

  function getCartTotals() {
    const items = Object.values(state.cart)
      .map(resolveCartEntry)
      .filter(Boolean);
    return {
      items,
      count: items.reduce((s, i) => s + i.quantite, 0),
      total: items.reduce((s, i) => s + i.prix_fcfa * i.quantite, 0),
    };
  }

  function addDish(platId) {
    const dish = state.plats.find((p) => p.id === platId);
    if (!dish || !dish.disponible) return;
    const variant = getActiveVariant(dish);
    const side = getActiveSide(dish);
    const key = buildCartKey(dish.id, variant ? variant.id : null, side);
    changeCartKeyQty(key, 1, {
      platId: dish.id,
      variantId: variant ? variant.id : null,
      side,
      toastName: variant ? `${dish.nom} (${variant.label})` : dish.nom,
    });
  }

  function changeCartKeyQty(key, delta, meta = null) {
    const existing = state.cart[key];
    const currentQty = existing ? existing.quantite : 0;
    const nextQty = Math.max(0, Math.min(50, currentQty + delta));

    if (nextQty === 0) {
      delete state.cart[key];
    } else if (existing) {
      existing.quantite = nextQty;
    } else if (meta) {
      state.cart[key] = {
        platId: meta.platId,
        variantId: meta.variantId || null,
        side: meta.side || '',
        quantite: nextQty,
      };
    }

    saveCart();
    renderMenu();
    renderCartBar();
    if ($('cart-modal').classList.contains('open')) {
      renderCartModal();
    }
    if (delta > 0 && currentQty === 0 && meta && meta.toastName) {
      showToast(`${meta.toastName} ajouté`);
    }
  }

  function renderHeader() {
    applyTheme(state.restaurant);
    const isTakeaway = state.orderMode === 'emporter';
    document.title = isTakeaway
      ? `${state.restaurant.nom} — À emporter`
      : `${state.restaurant.nom} — Table ${state.tableNum}`;
    $('brand-mark').textContent = getInitials(state.restaurant.nom);
    $('brand-name').textContent = state.restaurant.nom;
    $('brand-sub').textContent = state.restaurant.sousTitre || "Saveurs d'ici et d'ailleurs";
    $('table-badge-label').textContent = isTakeaway
      ? (state.pickupTime ? `À emporter · ${state.pickupTime}` : 'À emporter')
      : `Table ${state.tableNum}`;
    const badgeBtn = $('btn-table-badge');
    if (badgeBtn) {
      badgeBtn.classList.toggle('is-takeaway', isTakeaway);
      badgeBtn.disabled = !isTakeaway && state.tableLocked;
      badgeBtn.style.cursor = !isTakeaway && state.tableLocked ? 'default' : 'pointer';
      badgeBtn.setAttribute(
        'aria-label',
        isTakeaway
          ? 'Modifier la commande à emporter'
          : state.tableLocked
          ? `Table ${state.tableNum}`
          : 'Changer de numéro de table'
      );
    }

    const infoHoraires = $('info-horaires');
    if (infoHoraires) infoHoraires.textContent = state.restaurant.horaires || 'Petit-déj 7h–10h · Déj & Dîner dès 11h';

    const openPill = $('open-status-pill');
    if (openPill) {
      const open = isRestaurantOpenNow();
      openPill.classList.toggle('is-closed', !open);
      openPill.textContent = open ? 'Ouvert' : 'Fermé · 7h';
    }

    const infoTel = $('info-tel');
    if (infoTel) {
      const tel = state.restaurant.telephone || '07 00 99 18 38';
      infoTel.textContent = tel;
      infoTel.href = `tel:+225${tel.replace(/[^\d]/g, '')}`;
    }

    const footerTel = $('footer-tel');
    if (footerTel) {
      const tel = state.restaurant.telephone || '07 00 99 18 38';
      footerTel.textContent = tel;
      footerTel.href = `tel:+225${tel.replace(/[^\d]/g, '')}`;
    }
  }

  function getLotMetaForCategory(cat) {
    const label = `${cat.groupe || ''} ${cat.nom || ''}`;
    if (/petit[- ]?d[eé]j|sandwich|matin/i.test(label)) {
      return { id: 'lot-petit-dej', nom: 'Petit-Déjeuner', subtitle: '7h–10h · Formules, sandwichs & assiettes', ordre: 1 };
    }
    if (/boisson|jus|soda|eau|chaud|bi[eè]re|vin/i.test(label)) {
      return { id: 'lot-boissons', nom: 'Boissons', subtitle: 'Jus frais, eaux, sodas, chaudes, bières & vins', ordre: 99 };
    }
    return {
      id: `lot-${cat.id}`,
      nom: cat.nom,
      subtitle: cat.groupe || '',
      ordre: Number(cat.ordre) || 50,
    };
  }

  function buildMenuLots() {
    const categories = getCategories();
    const map = new Map();
    categories.forEach((cat) => {
      const meta = getLotMetaForCategory(cat);
      if (!map.has(meta.id)) {
        map.set(meta.id, { ...meta, categories: [] });
      }
      map.get(meta.id).categories.push(cat);
    });
    return Array.from(map.values()).sort((a, b) => a.ordre - b.ordre);
  }

  function getCartQtyForCategoryIds(catIds) {
    let total = 0;
    Object.values(state.cart).forEach((entry) => {
      if (!entry || entry.quantite <= 0) return;
      const dish = state.plats.find((p) => p.id === entry.platId);
      if (dish && dish.disponible && catIds.has(dish.categorie_id)) {
        total += entry.quantite;
      }
    });
    return total;
  }

  function renderDishCardHtml(dish, sidesList) {
    const activeVar = getActiveVariant(dish);
    const activeSide = getActiveSide(dish);
    const displayPrice = activeVar ? activeVar.prix_fcfa : dish.prix_fcfa;
    const currentKey = buildCartKey(dish.id, activeVar ? activeVar.id : null, activeSide);
    const qty = dish.disponible && state.cart[currentKey] ? state.cart[currentKey].quantite : 0;

    const variantsHtml = dish.variantes
      ? `<div class="variant-row" role="group" aria-label="Format pour ${escapeHtml(dish.nom)}">
          ${dish.variantes
            .map(
              (v) =>
                `<button type="button" class="variant-pill tabular ${activeVar && v.id === activeVar.id ? 'active' : ''}" data-var-plat="${escapeHtml(dish.id)}" data-var-id="${escapeHtml(v.id)}">${escapeHtml(v.label)} · ${formatFCFA(v.prix_fcfa).replace(' FCFA', '')}</button>`
            )
            .join('')}
        </div>`
      : '';

    const sideHtml = dish.accompagnementOffert && dish.disponible
      ? `<label class="side-row">
          <span>Accomp. offert :</span>
          <select class="side-select" data-side-plat="${escapeHtml(dish.id)}">
            ${sidesList
              .map(
                (s) =>
                  `<option value="${escapeHtml(s)}" ${s === activeSide ? 'selected' : ''}>${escapeHtml(s)}</option>`
              )
              .join('')}
          </select>
        </label>`
      : '';

    const actionHtml = !dish.disponible
      ? `<button type="button" class="btn-add" disabled>Épuisé</button>`
      : qty === 0
      ? `<button type="button" class="btn-add" data-add="${escapeHtml(dish.id)}">+ Ajouter</button>`
      : `<div class="stepper" role="group" aria-label="Quantité pour ${escapeHtml(dish.nom)}">
           <button type="button" data-dec-key="${escapeHtml(currentKey)}" aria-label="Retirer">−</button>
           <span class="tabular">${qty}</span>
           <button type="button" data-inc-key="${escapeHtml(currentKey)}" aria-label="Ajouter">+</button>
         </div>`;

    return `
      <article class="dish-card ${dish.disponible ? '' : 'unavailable'}">
        <div class="dish-photo">
          <img src="${escapeHtml(safeUrl(dish.photo_url))}" alt="${escapeHtml(dish.nom)}" loading="lazy" />
          ${dish.badge && dish.disponible ? `<span class="dish-tag">${escapeHtml(dish.badge)}</span>` : ''}
          ${!dish.disponible ? `<span class="dish-tag">Indisponible</span>` : ''}
        </div>
        <div class="dish-body">
          <div>
            <h3 class="dish-name">${escapeHtml(dish.nom)}</h3>
            <p class="dish-desc">${escapeHtml(dish.description || '')}</p>
            ${variantsHtml}
            ${sideHtml}
          </div>
          <div class="dish-footer">
            <span class="dish-price tabular">${formatFCFA(displayPrice)}</span>
            ${actionHtml}
          </div>
        </div>
      </article>
    `;
  }

  function renderCategories() {
    const nav = $('category-filters');
    const lots = buildMenuLots();
    const allChip = `<button type="button" class="cat-chip ${state.activeLot === 'all' ? 'active' : ''}" data-lot-chip="all">Tout</button>`;
    const lotChips = lots
      .map(
        (lot) =>
          `<button type="button" class="cat-chip ${state.activeLot === lot.id ? 'active' : ''}" data-lot-chip="${escapeHtml(lot.id)}">${escapeHtml(lot.nom)}</button>`
      )
      .join('');
    nav.innerHTML = allChip + lotChips;

    nav.querySelectorAll('[data-lot-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = btn.dataset.lotChip;
        state.activeLot = picked;
        if (picked !== 'all') {
          state.expandedLots.add(picked);
        }
        renderCategories();
        renderMenu();
        btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        if (picked !== 'all') {
          setTimeout(() => {
            const target = document.getElementById(`acc-${picked}`);
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 40);
        }
      });
    });
  }

  function renderMenu() {
    const container = $('menu-content');
    const query = state.searchQuery.trim().toLowerCase();
    const sidesList = window.APP_CONFIG.accompagnementsOfferts || [];
    const allLots = buildMenuLots();

    const lotsData = allLots
      .filter((lot) => state.activeLot === 'all' || lot.id === state.activeLot)
      .map((lot) => {
        const subGroups = lot.categories
          .map((cat) => {
            const dishes = state.plats.filter((p) => {
              if (p.categorie_id !== cat.id) return false;
              if (!query) return true;
              return (
                p.nom.toLowerCase().includes(query) ||
                (p.description || '').toLowerCase().includes(query) ||
                cat.nom.toLowerCase().includes(query) ||
                lot.nom.toLowerCase().includes(query)
              );
            });
            return { cat, dishes };
          })
          .filter((g) => g.dishes.length > 0);
        const totalDishes = subGroups.reduce((s, g) => s + g.dishes.length, 0);
        const catIds = new Set(lot.categories.map((c) => c.id));
        const inCartQty = getCartQtyForCategoryIds(catIds);
        return { lot, subGroups, totalDishes, inCartQty };
      })
      .filter((entry) => entry.totalDishes > 0);

    if (lotsData.length === 0) {
      container.innerHTML = `<div class="empty-state">
         <p style="margin:0 0 8px;font-weight:700;color:var(--ink)">Aucun plat trouvé</p>
         <p style="margin:0;font-size:13px">Essayez un autre mot-clé ou changez de catégorie.</p>
       </div>`;
      return;
    }

    const totalVisibleDishes = lotsData.reduce((s, e) => s + e.totalDishes, 0);
    const allExpanded = lotsData.every((e) => state.expandedLots.has(e.lot.id));

    const getLotCountLabel = (lot, count) => {
      if (lot.id === 'lot-boissons' || /boisson|jus|soda|bi[eè]re|vin/i.test(lot.nom || '')) {
        return `${count} ${count > 1 ? 'boissons' : 'boisson'}`;
      }
      if (lot.id === 'lot-petit-dej' || /petit[- ]?d[eé]j/i.test(lot.nom || '')) {
        return `${count} choix`;
      }
      return `${count} ${count > 1 ? 'plats' : 'plat'}`;
    };

    const toolbarHtml = !query && lotsData.length > 1
      ? `<div class="lots-toolbar">
           <span class="lots-toolbar-count tabular">${lotsData.length} catégories · ${totalVisibleDishes} choix</span>
           <button id="btn-toggle-all-lots" type="button" class="lots-toggle-all">${allExpanded ? 'Tout fermer' : 'Tout ouvrir'}</button>
         </div>`
      : '';

    const sectionsHtml = lotsData
      .map(({ lot, subGroups, totalDishes, inCartQty }) => {
        const isOpen = Boolean(query) || state.activeLot !== 'all' || state.expandedLots.has(lot.id);

        const bodyHtml = subGroups
          .map(({ cat, dishes }) => {
            const subHead = subGroups.length > 1
              ? `<h3 class="lot-subhead">${escapeHtml(cat.nom)} <span class="tabular">(${dishes.length})</span></h3>`
              : '';
            const cardsHtml = dishes.map((d) => renderDishCardHtml(d, sidesList)).join('');
            return `<div class="lot-subgroup">${subHead}<div class="dish-grid">${cardsHtml}</div></div>`;
          })
          .join('');

        const abidjanHour = getAbidjanHour();
        const isBreakfastLot = lot.id === 'petit-dejeuner' || /petit[- ]?d[eé]j/i.test(lot.nom);
        const scheduleBadge = isBreakfastLot
          ? (abidjanHour >= 7 && abidjanHour < 11
              ? `<span class="lot-schedule-pill is-live">7h–10h</span>`
              : `<span class="lot-schedule-pill is-off">Servi 7h–10h</span>`)
          : '';

        return `
          <section id="acc-${escapeHtml(lot.id)}" class="menu-lot ${isOpen ? 'is-open' : ''}" aria-labelledby="lot-btn-${escapeHtml(lot.id)}">
            <button
              id="lot-btn-${escapeHtml(lot.id)}"
              type="button"
              class="menu-lot-trigger"
              data-toggle-lot="${escapeHtml(lot.id)}"
              aria-expanded="${isOpen ? 'true' : 'false'}"
              aria-controls="lot-panel-${escapeHtml(lot.id)}"
            >
              <div class="menu-lot-text">
                <span class="menu-lot-title">${escapeHtml(lot.nom)} ${scheduleBadge}</span>
                ${lot.subtitle ? `<span class="menu-lot-sub">${escapeHtml(lot.subtitle)}</span>` : ''}
              </div>
              <div class="menu-lot-meta">
                ${inCartQty > 0 ? `<span class="menu-lot-cart-pill tabular">${inCartQty}</span>` : ''}
                <span class="menu-lot-count tabular">${getLotCountLabel(lot, totalDishes)}</span>
                <svg class="menu-lot-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
              </div>
            </button>
            <div id="lot-panel-${escapeHtml(lot.id)}" class="menu-lot-panel" ${isOpen ? '' : 'hidden'}>
              ${bodyHtml}
            </div>
          </section>
        `;
      })
      .join('');

    container.innerHTML = toolbarHtml + sectionsHtml;

    const toggleAllBtn = $('btn-toggle-all-lots');
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener('click', () => {
        if (allExpanded) {
          lotsData.forEach((e) => state.expandedLots.delete(e.lot.id));
        } else {
          lotsData.forEach((e) => state.expandedLots.add(e.lot.id));
        }
        renderMenu();
      });
    }

    container.querySelectorAll('[data-toggle-lot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lotId = btn.dataset.toggleLot;
        if (state.activeLot !== 'all') {
          state.activeLot = 'all';
          state.expandedLots.delete(lotId);
          renderCategories();
          renderMenu();
          return;
        }
        if (state.expandedLots.has(lotId)) {
          state.expandedLots.delete(lotId);
        } else {
          state.expandedLots.add(lotId);
        }
        renderMenu();
      });
    });

    container.querySelectorAll('[data-var-plat]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.selectedVariant[btn.dataset.varPlat] = btn.dataset.varId;
        renderMenu();
      })
    );
    container.querySelectorAll('[data-side-plat]').forEach((sel) =>
      sel.addEventListener('change', () => {
        state.selectedSide[sel.dataset.sidePlat] = sel.value;
        renderMenu();
      })
    );
    container.querySelectorAll('[data-add]').forEach((b) =>
      b.addEventListener('click', () => addDish(b.dataset.add))
    );
    container.querySelectorAll('[data-inc-key]').forEach((b) =>
      b.addEventListener('click', () => changeCartKeyQty(b.dataset.incKey, 1))
    );
    container.querySelectorAll('[data-dec-key]').forEach((b) =>
      b.addEventListener('click', () => changeCartKeyQty(b.dataset.decKey, -1))
    );
  }

  function renderCartBar() {
    const { count, total } = getCartTotals();
    const bar = $('cart-bar');
    const orderBtn = $('btn-bar-order');
    const modeLabel = state.orderMode === 'emporter' ? 'À emporter' : `Table ${state.tableNum}`;

    $('cart-count').textContent = String(count);
    $('cart-total').textContent = formatFCFA(total);
    $('cart-label').textContent =
      count === 0 ? `${modeLabel} · Panier vide` : `${modeLabel} · Voir le panier`;

    bar.classList.toggle('empty', count === 0);
    orderBtn.disabled = count === 0;
  }

  function syncOverlayLock() {
    const readyEl = $('order-ready-screen');
    const splashEl = $('astou-splash');
    const welcomeEl = $('welcome-screen');
    const hasReady = Boolean(readyEl && !readyEl.classList.contains('hidden'));
    const hasSplash = Boolean(splashEl && !splashEl.classList.contains('hidden'));
    const hasWelcome = Boolean(welcomeEl && !welcomeEl.classList.contains('hidden'));
    const hasModal = Boolean(document.querySelector('.modal-backdrop.open'));
    const locked = hasReady || hasSplash || hasWelcome || hasModal;
    document.documentElement.classList.toggle('is-overlay-open', locked);
    document.body.classList.toggle('is-overlay-open', locked);
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  function openModal(id) {
    $(id).classList.add('open');
    syncOverlayLock();
  }

  function closeModal(id) {
    $(id).classList.remove('open');
    syncOverlayLock();
  }

  function renderCartModal() {
    const { items, total } = getCartTotals();
    const isTakeaway = state.orderMode === 'emporter';
    const modeLabel = isTakeaway ? 'À emporter' : `Table ${state.tableNum}`;
    $('cart-modal-title').textContent = `Votre commande · ${modeLabel}`;
    $('cart-modal-total').textContent = formatFCFA(total);
    const clientLbl = $('cart-client-label');
    if (clientLbl) {
      const bits = [];
      if (state.clientName) bits.push(state.clientName);
      if (isTakeaway) {
        bits.push('À emporter');
        if (state.pickupTime) bits.push(`Retrait ${state.pickupTime}`);
      } else {
        bits.push(`Table ${state.tableNum}`);
      }
      clientLbl.textContent = bits.join(' · ') || modeLabel;
    }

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
            <p class="cart-item-name">${escapeHtml(item.displayName)}</p>
            <p class="cart-item-price tabular">${formatFCFA(item.prix_fcfa)} × ${item.quantite} = <strong>${formatFCFA(item.prix_fcfa * item.quantite)}</strong></p>
          </div>
          <div class="stepper">
            <button type="button" data-modal-dec="${escapeHtml(item.key)}" aria-label="Retirer">−</button>
            <span class="tabular">${item.quantite}</span>
            <button type="button" data-modal-inc="${escapeHtml(item.key)}" aria-label="Ajouter">+</button>
          </div>
        </div>
      `
      )
      .join('');

    $('cart-modal-items').querySelectorAll('[data-modal-inc]').forEach((b) =>
      b.addEventListener('click', () => changeCartKeyQty(b.dataset.modalInc, 1))
    );
    $('cart-modal-items').querySelectorAll('[data-modal-dec]').forEach((b) =>
      b.addEventListener('click', () => changeCartKeyQty(b.dataset.modalDec, -1))
    );
    renderCartUpsell(items);
  }

  function renderCartUpsell(cartItems) {
    const wrap = $('cart-upsell');
    const listEl = $('cart-upsell-list');
    if (!wrap || !listEl) return;

    const cats = getCategories();
    const catLabel = (c) => `${c.slug_key || ''} ${c.nom || ''} ${c.groupe || ''}`;
    const drinkCatIds = new Set(
      cats
        .filter((c) => /boisson|jus|soda|eau|rafra|bi[eè]re|vin|chaude|caf[eé]/i.test(catLabel(c)))
        .map((c) => c.id)
    );
    const coldDrinkCatIds = new Set(
      cats
        .filter((c) => /jus|soda|eau|rafra/i.test(`${c.slug_key || ''} ${c.nom || ''}`))
        .map((c) => c.id)
    );
    if (!drinkCatIds.size || !cartItems.length) {
      wrap.classList.add('hidden');
      return;
    }

    const hasDrink = cartItems.some((it) => {
      const d = state.plats.find((p) => p.id === it.plat_id);
      return d && drinkCatIds.has(d.categorie_id);
    });
    if (hasDrink) {
      wrap.classList.add('hidden');
      return;
    }

    const coldSuggestions = state.plats.filter(
      (p) => p.disponible && coldDrinkCatIds.has(p.categorie_id)
    );
    const pool = coldSuggestions.length
      ? coldSuggestions
      : state.plats.filter((p) => p.disponible && drinkCatIds.has(p.categorie_id));
    const suggestions = pool.slice(0, 3);
    if (!suggestions.length) {
      wrap.classList.add('hidden');
      return;
    }

    wrap.classList.remove('hidden');
    listEl.innerHTML = suggestions
      .map((d) => {
        const activeVar = getActiveVariant(d);
        const price = activeVar ? activeVar.prix_fcfa : d.prix_fcfa;
        return `<button type="button" class="upsell-chip" data-upsell-add="${escapeHtml(d.id)}">+ ${escapeHtml(d.nom)} <span class="tabular">${formatFCFA(price)}</span></button>`;
      })
      .join('');
    listEl.querySelectorAll('[data-upsell-add]').forEach((btn) => {
      btn.addEventListener('click', () => addDish(btn.dataset.upsellAdd));
    });
  }

  function renderReorderBanner() {
    const banner = $('reorder-banner');
    const sumEl = $('reorder-summary');
    if (!banner || !sumEl) return;
    const last = getLastSavedOrder();
    if (!last || !Array.isArray(last.items) || !last.items.length) {
      banner.classList.add('hidden');
      return;
    }
    const valid = last.items.filter((it) => state.plats.some((p) => p.id === it.plat_id && p.disponible));
    if (!valid.length) {
      banner.classList.add('hidden');
      return;
    }
    sumEl.textContent = valid.map((it) => `${it.quantite}× ${it.nom}`).join(', ');
    banner.classList.remove('hidden');
  }

  function applyLastOrderToCart() {
    const last = getLastSavedOrder();
    if (!last || !Array.isArray(last.items)) return;
    let added = 0;
    last.items.forEach((it) => {
      const dish = state.plats.find((p) => p.id === it.plat_id && p.disponible);
      if (!dish) return;
      const key = buildCartKey(dish.id, it.variant_id || null, it.side || '');
      const existing = state.cart[key];
      state.cart[key] = {
        platId: dish.id,
        variantId: it.variant_id || null,
        side: it.side || '',
        quantite: Math.min(50, (existing ? existing.quantite : 0) + (Number(it.quantite) || 1)),
      };
      added += 1;
    });
    if (!added) {
      showToast('Ces plats ne sont plus disponibles.');
      return;
    }
    saveCart();
    renderMenu();
    renderCartBar();
    renderCartModal();
    openModal('cart-modal');
    showToast('Dernière commande ajoutée au panier !');
  }

  function setWelcomeMode(mode) {
    const valid = ['table', 'emporter', 'reservation'].includes(mode) ? mode : 'table';
    state.welcomeMode = valid;

    document.querySelectorAll('#welcome-mode-tabs [data-mode]').forEach((btn) => {
      const active = btn.dataset.mode === valid;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    const fTable = $('welcome-fields-table');
    const fEmp = $('welcome-fields-emporter');
    const fRes = $('welcome-fields-reservation');
    if (fTable) fTable.classList.toggle('hidden', valid !== 'table');
    if (fEmp) fEmp.classList.toggle('hidden', valid !== 'emporter');
    if (fRes) fRes.classList.toggle('hidden', valid !== 'reservation');

    const submitBtn = $('welcome-submit');
    if (submitBtn) {
      if (valid === 'emporter') submitBtn.textContent = 'Commander à emporter';
      else if (valid === 'reservation') submitBtn.textContent = 'Confirmer ma réservation';
      else submitBtn.textContent = 'Accéder au menu';
    }

    const errEl = $('welcome-error');
    if (errEl) errEl.classList.add('hidden');
  }

  function renderWelcomeScreen() {
    const screen = $('welcome-screen');
    if (!screen) return;
    const mono = $('welcome-monogram');
    const title = $('welcome-title');
    if (mono) mono.textContent = getInitials(state.restaurant.nom);
    if (title) title.textContent = state.restaurant.nom;

    const nameInput = $('welcome-name');
    if (nameInput && !nameInput.value) {
      nameInput.value = state.clientName || '';
    }

    const select = $('welcome-table');
    const maxTables = Number(state.restaurant.nb_tables) || 20;
    if (select) {
      const prevSelected = Number(select.value);
      const selectedTable = !state.tableLocked && prevSelected >= 1 && prevSelected <= maxTables
        ? prevSelected
        : state.tableNum;
      select.innerHTML = Array.from({ length: maxTables }, (_, i) => i + 1)
        .map((n) => `<option value="${n}" ${n === selectedTable ? 'selected' : ''}>Table ${n}</option>`)
        .join('');
      select.disabled = state.tableLocked;
    }

    const hint = $('welcome-table-hint');
    if (hint) {
      if (state.tableLocked) {
        hint.textContent = `Table ${state.tableNum} détectée automatiquement depuis le QR Code.`;
        hint.classList.remove('hidden');
      } else {
        hint.classList.add('hidden');
      }
    }

    const phoneEmp = $('welcome-phone-emp');
    const phoneRes = $('welcome-phone-res');
    if (phoneEmp && !phoneEmp.value) phoneEmp.value = state.phone || '';
    if (phoneRes && !phoneRes.value) phoneRes.value = state.phone || '';

    const pickupInput = $('welcome-pickup-time');
    if (pickupInput && !pickupInput.value) {
      pickupInput.value = state.pickupTime || defaultRoundedTime(30);
    }

    const resDateInput = $('welcome-res-date');
    if (resDateInput) {
      const today = defaultTodayIso();
      resDateInput.min = today;
      if (!resDateInput.value) resDateInput.value = today;
    }

    const resTimeInput = $('welcome-res-time');
    if (resTimeInput && !resTimeInput.value) {
      resTimeInput.value = defaultRoundedTime(60);
    }

    setWelcomeMode(state.welcomeMode);
  }

  function openWelcomeScreen(initialMode = null, options = {}) {
    const screen = $('welcome-screen');
    if (!screen) return;
    if (initialMode) {
      state.welcomeMode = initialMode;
    } else if (state.orderMode === 'emporter') {
      state.welcomeMode = 'emporter';
    } else {
      state.welcomeMode = 'table';
    }
    renderWelcomeScreen();
    $('welcome-error').classList.add('hidden');
    screen.classList.remove('hidden');
    syncOverlayLock();
    if (options.autoFocus !== false) {
      setTimeout(() => {
        const nameInput = $('welcome-name');
        if (nameInput) nameInput.focus();
      }, 60);
    }
  }

  function closeWelcomeScreen() {
    const screen = $('welcome-screen');
    if (!screen) return;
    screen.classList.add('hidden');
    syncOverlayLock();
  }

  function showWelcomeError(msg, focusEl = null) {
    const errEl = $('welcome-error');
    errEl.textContent = msg;
    errEl.classList.remove('hidden');
    if (focusEl) focusEl.focus();
  }

  function formatDateFr(isoDate) {
    try {
      const [y, m, d] = String(isoDate || '').split('-').map(Number);
      if (!y || !m || !d) return isoDate;
      return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'long' }).format(
        new Date(y, m - 1, d)
      );
    } catch {
      return isoDate;
    }
  }

  let lastResSubmitAt = 0;

  async function handleWelcomeSubmit(e) {
    e.preventDefault();
    const errEl = $('welcome-error');
    const nameVal = ($('welcome-name').value || '').trim();
    const mode = state.welcomeMode;

    if (nameVal.length < 2) {
      showWelcomeError('Veuillez renseigner votre nom (au moins 2 lettres).', $('welcome-name'));
      return;
    }

    if (mode === 'table') {
      const maxTables = Number(state.restaurant.nb_tables) || 20;
      const rawTable = state.tableLocked ? state.tableNum : Number($('welcome-table').value);
      if (!Number.isInteger(rawTable) || rawTable < 1 || rawTable > maxTables) {
        showWelcomeError(`Veuillez choisir une table valide (1 à ${maxTables}).`);
        return;
      }

      errEl.classList.add('hidden');
      state.clientName = nameVal;
      state.orderMode = 'table';
      safeLsSet(CLIENT_NAME_KEY, nameVal);
      safeLsSet(ORDER_MODE_KEY, 'table');
      try { sessionStorage.setItem(WELCOMED_SESSION_KEY, '1'); } catch { /* ignore */ }

      if (!state.tableLocked) {
        setTableNumber(rawTable);
      } else {
        loadCart();
        renderHeader();
        renderMenu();
        renderCartBar();
      }
      if ($('cart-modal').classList.contains('open')) renderCartModal();
      closeWelcomeScreen();
      showToast(`Bienvenue ${nameVal} · Table ${state.tableNum}`);
      return;
    }

    if (mode === 'emporter') {
      const phoneVal = ($('welcome-phone-emp').value || '').trim();
      const digits = phoneVal.replace(/[^\d]/g, '');
      const pickupVal = ($('welcome-pickup-time').value || '').trim();
      if (digits.length < 6) {
        showWelcomeError('Veuillez renseigner un numéro de téléphone valide.', $('welcome-phone-emp'));
        return;
      }
      if (!pickupVal) {
        showWelcomeError('Veuillez choisir votre heure de retrait.', $('welcome-pickup-time'));
        return;
      }

      errEl.classList.add('hidden');
      state.clientName = nameVal;
      state.phone = phoneVal;
      state.pickupTime = pickupVal;
      state.orderMode = 'emporter';
      safeLsSet(CLIENT_NAME_KEY, nameVal);
      safeLsSet(CLIENT_PHONE_KEY, phoneVal);
      safeLsSet(PICKUP_TIME_KEY, pickupVal);
      safeLsSet(ORDER_MODE_KEY, 'emporter');
      try { sessionStorage.setItem(WELCOMED_SESSION_KEY, '1'); } catch { /* ignore */ }

      loadCart();
      renderHeader();
      renderMenu();
      renderCartBar();
      if ($('cart-modal').classList.contains('open')) renderCartModal();
      closeWelcomeScreen();
      showToast(`À emporter · Retrait prévu à ${pickupVal}`);
      return;
    }

    // Mode réservation de table à distance
    const phoneVal = ($('welcome-phone-res').value || '').trim();
    const digits = phoneVal.replace(/[^\d]/g, '');
    const resDate = ($('welcome-res-date').value || '').trim();
    const resTime = ($('welcome-res-time').value || '').trim();
    const resGuests = Math.max(1, Math.min(50, Number($('welcome-res-guests').value) || 2));
    const resNote = ($('welcome-res-note').value || '').trim();

    if (digits.length < 6) {
      showWelcomeError('Veuillez renseigner un numéro de téléphone valide.', $('welcome-phone-res'));
      return;
    }
    if (!resDate) {
      showWelcomeError('Veuillez choisir la date de réservation.', $('welcome-res-date'));
      return;
    }
    if (!resTime) {
      showWelcomeError('Veuillez choisir l’heure d’arrivée.', $('welcome-res-time'));
      return;
    }

    const now = Date.now();
    if (now - lastResSubmitAt < 5000) {
      showWelcomeError('Veuillez patienter quelques secondes avant de renvoyer.');
      return;
    }
    lastResSubmitAt = now;

    errEl.classList.add('hidden');
    const submitBtn = $('welcome-submit');
    const prevText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Envoi en cours…';

    try {
      const reservation = await createReservation({
        clientNom: nameVal,
        telephone: phoneVal,
        dateReservation: resDate,
        heureReservation: resTime,
        nbPersonnes: resGuests,
        note: resNote,
      });

      state.clientName = nameVal;
      state.phone = phoneVal;
      safeLsSet(CLIENT_NAME_KEY, nameVal);
      safeLsSet(CLIENT_PHONE_KEY, phoneVal);
      try { sessionStorage.setItem(WELCOMED_SESSION_KEY, '1'); } catch { /* ignore */ }

      const waUrl = buildReservationWhatsAppUrl(reservation, state.restaurant);
      $('res-confirm-summary').textContent = `Merci ${nameVal} ! Réservation #${reservation.numero_reservation || ''}`;
      $('res-confirm-meta').textContent = `${formatDateFr(resDate)} à ${resTime} · ${resGuests} ${resGuests > 1 ? 'personnes' : 'personne'}`;
      $('res-confirm-wa-link').href = waUrl;
      $('welcome-res-note').value = '';

      closeWelcomeScreen();
      openModal('reserve-confirm-modal');
      window.open(waUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showWelcomeError(err.message || 'Impossible d’enregistrer la réservation.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = prevText;
    }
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

  let lastOrderSubmitAt = 0;

  function openPaymentChoiceModal() {
    const { items, total } = getCartTotals();
    if (items.length === 0) return;

    if (!state.clientName || state.clientName.trim().length < 2) {
      closeModal('cart-modal');
      openWelcomeScreen();
      return;
    }

    const isTakeaway = state.orderMode === 'emporter';
    const ctxEl = $('pay-choice-context');
    const totalEl = $('pay-choice-total');
    const cashTitleEl = $('pay-cash-title');
    const cashSubEl = $('pay-cash-sub');
    const hintEl = $('pay-choice-hint');

    if (ctxEl) {
      ctxEl.textContent = isTakeaway
        ? `À emporter${state.pickupTime ? ` · Retrait ${state.pickupTime}` : ''}`
        : `Sur place · Table ${state.tableNum}`;
    }
    if (totalEl) totalEl.textContent = formatFCFA(total);
    if (cashTitleEl) {
      cashTitleEl.textContent = isTakeaway ? 'Payer à la caisse (au retrait)' : 'Payer à la caisse';
    }
    if (cashSubEl) {
      cashSubEl.textContent = isTakeaway
        ? 'Réglez directement à la caisse en récupérant votre commande.'
        : `Vous êtes à la Table ${state.tableNum} : réglez en espèces ou sur place à la caisse.`;
    }
    if (hintEl) {
      hintEl.textContent = isTakeaway
        ? 'Votre commande est enregistrée dès votre choix.'
        : `Table ${state.tableNum} : votre commande part directement en cuisine.`;
    }

    const cashBtn = $('btn-pay-cash');
    const mobileBtn = $('btn-pay-saspay');
    if (cashBtn) {
      cashBtn.disabled = false;
      if (cashTitleEl) cashTitleEl.textContent = isTakeaway ? 'Payer à la caisse (au retrait)' : 'Payer à la caisse';
    }
    if (mobileBtn) {
      mobileBtn.disabled = false;
      const mobileTitle = mobileBtn.querySelector('strong');
      if (mobileTitle) mobileTitle.textContent = 'Payer par Mobile Money';
    }

    closeModal('cart-modal');
    openModal('payment-choice-modal');
  }

  async function submitCashOrder() {
    const { items } = getCartTotals();
    if (items.length === 0) return;

    const now = Date.now();
    if (now - lastOrderSubmitAt < 5000) {
      showToast('Veuillez patienter quelques secondes avant de renvoyer.');
      return;
    }

    if (!state.clientName || state.clientName.trim().length < 2) {
      closeModal('payment-choice-modal');
      openWelcomeScreen();
      return;
    }

    lastOrderSubmitAt = now;
    const isTakeaway = state.orderMode === 'emporter';
    const btn = $('btn-pay-cash');
    const mobileBtn = $('btn-pay-saspay');
    const titleEl = $('pay-cash-title');
    const originalTitle = titleEl ? titleEl.textContent : '';
    if (btn) btn.disabled = true;
    if (mobileBtn) mobileBtn.disabled = true;
    if (titleEl) titleEl.textContent = 'Enregistrement…';

    try {
      const order = await createOrder({
        tableNum: state.tableNum,
        items,
        noteClient: $('order-note').value,
        clientName: state.clientName,
        orderMode: state.orderMode,
        phone: isTakeaway ? state.phone : '',
        pickupTime: isTakeaway ? state.pickupTime : '',
        paymentMethod: 'caisse',
      });

      const waUrl = buildWhatsAppUrl(order, state.restaurant);
      state.lastOrder = order;
      state.lastWhatsAppUrl = waUrl;
      rememberOrder(order);
      requestReadyNotificationPermission();
      startTrackingOrder(order);
      renderReorderBanner();

      state.cart = {};
      saveCart();
      $('order-note').value = '';
      renderMenu();
      renderCartBar();
      closeModal('payment-choice-modal');

      $('confirm-modal-title').textContent = 'Commande enregistrée';
      $('confirm-order-num').textContent = isTakeaway
        ? `Merci ${state.clientName} ! À emporter #${order.numero_commande}${state.pickupTime ? ` · Retrait ${state.pickupTime}` : ''}`
        : state.clientName
        ? `Merci ${state.clientName} ! Commande #${order.numero_commande} · Table ${order.table_num}`
        : `Commande #${order.numero_commande} · Table ${order.table_num}`;
      $('confirm-order-total').textContent = `${formatFCFA(order.total_fcfa)} · À la caisse`;
      const descEl = $('confirm-order-desc');
      if (descEl) {
        descEl.textContent = 'Appuyez ci-dessous pour envoyer votre commande sur WhatsApp si la fenêtre ne s’est pas ouverte automatiquement.';
      }
      const waLink = $('confirm-wa-link');
      if (waLink) {
        waLink.href = waUrl;
        waLink.classList.remove('hidden');
      }
      openModal('confirm-modal');

      window.open(waUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err.message || 'Impossible d’enregistrer la commande');
    } finally {
      if (btn) btn.disabled = false;
      if (mobileBtn) mobileBtn.disabled = false;
      if (titleEl) titleEl.textContent = originalTitle || 'Payer à la caisse';
    }
  }

  const SASPAY_SESSION_KEY = 'mqr_pdv_saspay_session_v1';

  async function submitSasPayOrder() {
    const { items } = getCartTotals();
    if (items.length === 0) return;

    const now = Date.now();
    if (now - lastOrderSubmitAt < 5000) {
      showToast('Veuillez patienter quelques secondes avant de renvoyer.');
      return;
    }

    if (!state.clientName || state.clientName.trim().length < 2) {
      closeModal('payment-choice-modal');
      openWelcomeScreen();
      return;
    }

    lastOrderSubmitAt = now;
    const isTakeaway = state.orderMode === 'emporter';
    const btn = $('btn-pay-saspay');
    const cashBtn = $('btn-pay-cash');
    const titleEl = btn ? btn.querySelector('strong') : null;
    if (btn) btn.disabled = true;
    if (cashBtn) cashBtn.disabled = true;
    const originalText = titleEl ? titleEl.textContent : '';
    if (titleEl) titleEl.textContent = 'Connexion au paiement sécurisé…';

    try {
      const res = await fetch('/api/saspay/create-checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tableNum: state.tableNum,
          orderMode: state.orderMode,
          clientName: state.clientName,
          phone: isTakeaway ? state.phone : '',
          pickupTime: isTakeaway ? state.pickupTime : '',
          noteClient: $('order-note').value,
          items: items.map((i) => ({
            plat_id: i.plat_id || i.id,
            variant_id: i.variant_id || null,
            side: i.side || null,
            quantite: i.quantite,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.checkout_url || !data.session_id) {
        throw new Error(data.error || 'Paiement mobile indisponible. Choisissez « Payer à la caisse ».');
      }

      try {
        sessionStorage.setItem(SASPAY_SESSION_KEY, data.session_id);
        localStorage.setItem(SASPAY_SESSION_KEY, data.session_id);
      } catch { /* ignore */ }

      if (data.order) {
        rememberOrder(data.order);
        requestReadyNotificationPermission();
        startTrackingOrder(data.order);
      }
      state.cart = {};
      saveCart();
      $('order-note').value = '';
      window.location.href = data.checkout_url;
    } catch (err) {
      showToast(err.message || 'Impossible de lancer le paiement en ligne.');
      if (btn) btn.disabled = false;
      if (cashBtn) cashBtn.disabled = false;
      if (titleEl) titleEl.textContent = originalText || 'Payer par Mobile Money';
    }
  }

  async function checkPendingSasPayReturn() {
    const params = new URLSearchParams(window.location.search);
    const paidOrder = params.get('paid_order');
    const urlOrderId = params.get('oid') || params.get('order_id') || '';
    const urlSession = params.get('session_id') || params.get('checkout_session_id') || '';
    let sessionId = urlSession;
    if (!sessionId) {
      try { sessionId = sessionStorage.getItem(SASPAY_SESSION_KEY) || localStorage.getItem(SASPAY_SESSION_KEY) || ''; } catch { /* ignore */ }
    }
    if (!paidOrder && !urlOrderId && !urlSession) return;

    const verifyQuery = sessionId
      ? `session_id=${encodeURIComponent(sessionId)}`
      : (urlOrderId ? `order_id=${encodeURIComponent(urlOrderId)}` : '');

    if (!verifyQuery) {
      closeWelcomeScreen();
      showToast(`Retour commande #${paidOrder} — vérification du paiement en cours…`);
      return;
    }

    const cleanReturnParams = () => {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('paid_order');
      cleanUrl.searchParams.delete('oid');
      cleanUrl.searchParams.delete('order_id');
      cleanUrl.searchParams.delete('session_id');
      cleanUrl.searchParams.delete('checkout_session_id');
      cleanUrl.searchParams.delete('paiement');
      window.history.replaceState({}, '', cleanUrl.toString());
    };

    try {
      let data = {};
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const res = await fetch(`/api/saspay/verify?${verifyQuery}`);
        data = await res.json().catch(() => ({}));
        if (data.paid) break;
        const st = String(data.status || '').toUpperCase();
        if (st === 'EXPIRED' || st === 'CANCELLED' || st === 'FAILED' || res.status === 404 || res.status === 400) {
          break;
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }

      try {
        sessionStorage.removeItem(SASPAY_SESSION_KEY);
        localStorage.removeItem(SASPAY_SESSION_KEY);
      } catch { /* ignore */ }
      cleanReturnParams();

      if (data.paid) {
        closeWelcomeScreen();
        const splash = $('astou-splash');
        if (splash) splash.classList.add('hidden');
        const num = data.numero_commande || paidOrder || '';
        const titleEl = $('confirm-modal-title');
        if (titleEl) titleEl.textContent = 'Paiement effectué avec succès';
        $('confirm-order-num').textContent = num ? `Commande #${num} · Payée` : 'Commande payée';
        $('confirm-order-total').textContent = data.amount
          ? formatFCFA(Math.round(Number(data.amount)))
          : 'Payée';
        const descEl = $('confirm-order-desc');
        if (descEl) {
          descEl.textContent = 'Merci ! Votre paiement Mobile Money est confirmé. Votre commande a été transmise directement à la cuisine.';
        }
        const waLink = $('confirm-wa-link');
        if (waLink) waLink.classList.add('hidden');
        openModal('confirm-modal');
        showToast('Paiement effectué avec succès !');
        const trackedId = data.order_id || urlOrderId;
        if (trackedId) {
          startTrackingOrder({
            id: trackedId,
            numero_commande: num,
            table_num: state.tableNum,
            order_mode: state.orderMode,
          });
        }
      } else {
        showToast('Paiement en attente ou annulé. Vous pouvez réessayer ou payer à la caisse.');
      }
    } catch {
      showToast('Vérification du paiement indisponible pour le moment.');
    }
  }

  /* ---- Suivi temps réel & écran noir « Votre commande est prête. Bon appétit. » ---- */
  const ACTIVE_ORDER_KEY = 'mqr_pdv_active_order_v1';
  const READY_NOTIFIED_KEY = 'mqr_pdv_ready_notified_v1';
  const TRACKER_MAX_AGE_MS = 3 * 60 * 60 * 1000;
  let trackerTimerId = null;
  let activeTrackedOrder = null;

  function loadActiveTrackedOrder() {
    try {
      const raw = localStorage.getItem(ACTIVE_ORDER_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.id) return null;
      if (Date.now() - (Number(parsed.createdAt) || 0) > TRACKER_MAX_AGE_MS) {
        localStorage.removeItem(ACTIVE_ORDER_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function hasNotifiedReady(orderId) {
    try {
      const list = JSON.parse(localStorage.getItem(READY_NOTIFIED_KEY) || '[]');
      return Array.isArray(list) && list.includes(String(orderId));
    } catch {
      return false;
    }
  }

  function markNotifiedReady(orderId) {
    try {
      const list = JSON.parse(localStorage.getItem(READY_NOTIFIED_KEY) || '[]');
      const next = Array.isArray(list) ? list.filter((x) => x !== String(orderId)) : [];
      next.unshift(String(orderId));
      localStorage.setItem(READY_NOTIFIED_KEY, JSON.stringify(next.slice(0, 20)));
    } catch { /* ignore */ }
  }

  function requestReadyNotificationPermission() {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch { /* ignore */ }
  }

  function playReadyChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const notes = [587.33, 880, 1174.66];
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          const start = ctx.currentTime + idx * 0.16;
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.22, start + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(start);
          osc.stop(start + 0.6);
        });
      }
    } catch { /* ignore */ }

    try {
      if ('speechSynthesis' in window) {
        const utter = new SpeechSynthesisUtterance('Votre commande est prête. Bon appétit.');
        utter.lang = 'fr-FR';
        utter.rate = 0.96;
        window.speechSynthesis.speak(utter);
      }
    } catch { /* ignore */ }
  }

  function showOrderReadyScreen(order) {
    const screen = $('order-ready-screen');
    if (!screen) return;
    const isTakeaway = order.order_mode === 'emporter';
    const metaEl = $('order-ready-meta');
    if (metaEl) {
      const numPart = order.numero_commande ? `Commande #${order.numero_commande}` : 'Commande prête';
      const placePart = isTakeaway
        ? 'À emporter'
        : order.table_num
        ? `Table ${order.table_num}`
        : '';
      metaEl.textContent = placePart ? `${numPart} · ${placePart}` : numPart;
    }

    const splash = $('astou-splash');
    if (splash) splash.classList.add('hidden');
    closeWelcomeScreen();
    screen.classList.remove('hidden');
    syncOverlayLock();

    try {
      if (navigator.vibrate) navigator.vibrate([250, 120, 250, 120, 400]);
    } catch { /* ignore */ }
    playReadyChime();

    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('Petit Dakar - Vridi', {
          body: 'Votre commande est prête. Bon appétit.',
          icon: '/assets/icons/icon-192.png',
          tag: `pd-ready-${order.id}`,
        });
      }
    } catch { /* ignore */ }

    markNotifiedReady(order.id);
    stopTrackingOrder();
  }

  function hideOrderReadyScreen() {
    const screen = $('order-ready-screen');
    if (screen) screen.classList.add('hidden');
    syncOverlayLock();
  }

  function renderLiveTracker() {
    const bar = $('live-order-tracker');
    const txt = $('live-order-tracker-text');
    if (!bar || !txt) return;
    if (!activeTrackedOrder) {
      bar.classList.add('hidden');
      return;
    }
    const label = activeTrackedOrder.numero_commande
      ? `Commande #${activeTrackedOrder.numero_commande}`
      : 'Votre commande';
    txt.textContent = `${label} en cours — vous serez averti dès qu’elle est prête.`;
    bar.classList.remove('hidden');
  }

  function stopTrackingOrder() {
    if (trackerTimerId) {
      clearInterval(trackerTimerId);
      trackerTimerId = null;
    }
    activeTrackedOrder = null;
    try { localStorage.removeItem(ACTIVE_ORDER_KEY); } catch { /* ignore */ }
    renderLiveTracker();
  }

  async function checkActiveOrderStatus() {
    if (!activeTrackedOrder || !activeTrackedOrder.id) return;
    const order = activeTrackedOrder;
    if (hasNotifiedReady(order.id)) {
      stopTrackingOrder();
      return;
    }
    if (Date.now() - (Number(order.createdAt) || 0) > TRACKER_MAX_AGE_MS) {
      stopTrackingOrder();
      return;
    }

    // Secours mode local/démo (sans Supabase)
    try {
      const localOrders = typeof window.AppStore.getOrders === 'function' ? window.AppStore.getOrders() : [];
      const foundLocal = Array.isArray(localOrders)
        ? localOrders.find((o) => String(o.id) === String(order.id))
        : null;
      if (foundLocal && (foundLocal.statut === 'prete' || foundLocal.statut === 'pret')) {
        showOrderReadyScreen({ ...order, numero_commande: foundLocal.numero_commande || order.numero_commande });
        return;
      }
    } catch { /* ignore */ }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(order.id));
    if (!isUuid) return;

    try {
      const res = await fetch(`/api/order-status?id=${encodeURIComponent(order.id)}`, { cache: 'no-store' });
      if (res.status === 404) {
        stopTrackingOrder();
        return;
      }
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      if (data.ready || data.statut === 'prete' || data.statut === 'pret') {
        showOrderReadyScreen({
          ...order,
          numero_commande: data.numero_commande || order.numero_commande,
          table_num: data.table_num || order.table_num,
        });
      } else if (data.statut === 'annulee' || data.statut === 'servie') {
        stopTrackingOrder();
      }
    } catch { /* réessaie au prochain cycle */ }
  }

  function startTrackingOrder(order) {
    if (!order || !order.id) return;
    if (hasNotifiedReady(order.id)) return;
    activeTrackedOrder = {
      id: String(order.id),
      numero_commande: order.numero_commande || null,
      table_num: order.table_num || state.tableNum || null,
      order_mode: order.order_mode || state.orderMode || 'table',
      createdAt: Number(order.createdAt) || Date.now(),
    };
    try { localStorage.setItem(ACTIVE_ORDER_KEY, JSON.stringify(activeTrackedOrder)); } catch { /* ignore */ }
    renderLiveTracker();
    if (trackerTimerId) clearInterval(trackerTimerId);
    trackerTimerId = setInterval(checkActiveOrderStatus, 5000);
    setTimeout(checkActiveOrderStatus, 1500);
  }

  function initOrderReadyTracker() {
    const dismissReadyBtn = $('btn-order-ready-dismiss');
    if (dismissReadyBtn) {
      dismissReadyBtn.addEventListener('click', hideOrderReadyScreen);
    }
    const dismissTrackerBtn = $('btn-dismiss-tracker');
    if (dismissTrackerBtn) {
      dismissTrackerBtn.addEventListener('click', stopTrackingOrder);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && activeTrackedOrder) {
        checkActiveOrderStatus();
      }
    });
    const saved = loadActiveTrackedOrder();
    if (saved && !hasNotifiedReady(saved.id)) {
      startTrackingOrder(saved);
    }
  }

  function bindEvents() {
    document.querySelectorAll('#welcome-mode-tabs [data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setWelcomeMode(btn.dataset.mode));
    });

    const phoneEmp = $('welcome-phone-emp');
    const phoneRes = $('welcome-phone-res');
    if (phoneEmp && phoneRes) {
      phoneEmp.addEventListener('input', () => { phoneRes.value = phoneEmp.value; });
      phoneRes.addEventListener('input', () => { phoneEmp.value = phoneRes.value; });
    }

    const welcomeForm = $('welcome-form');
    if (welcomeForm) {
      welcomeForm.addEventListener('submit', handleWelcomeSubmit);
    }

    const openReserveBtn = $('btn-open-reserve');
    if (openReserveBtn) {
      openReserveBtn.addEventListener('click', () => openWelcomeScreen('reservation'));
    }

    const shareBtn = $('btn-share-menu');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        const shareUrl = 'https://www.petitdakar.app/';
        const shareData = {
          title: state.restaurant.nom || 'Petit Dakar - Vridi',
          text: `Découvrez le menu et commandez chez ${state.restaurant.nom || 'Petit Dakar - Vridi'} :`,
          url: shareUrl,
        };
        try {
          if (navigator.share) {
            await navigator.share(shareData);
            return;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
        try {
          await navigator.clipboard.writeText(shareUrl);
          showToast('Lien copié : www.petitdakar.app');
        } catch {
          showToast(shareUrl);
        }
      });
    }

    const reorderBtn = $('btn-reorder-last');
    if (reorderBtn) {
      reorderBtn.addEventListener('click', applyLastOrderToCart);
    }

    const browseAfterRes = $('btn-res-browse-menu');
    if (browseAfterRes) {
      browseAfterRes.addEventListener('click', () => {
        closeModal('reserve-confirm-modal');
        showToast('Bonne visite sur notre menu !');
      });
    }

    const editClientBtn = $('btn-edit-client');
    if (editClientBtn) {
      editClientBtn.addEventListener('click', () => {
        openWelcomeScreen();
      });
    }

    $('btn-table-badge').addEventListener('click', () => {
      if (state.orderMode === 'emporter') {
        openWelcomeScreen('emporter');
        return;
      }
      if (state.tableLocked) return;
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

    $('btn-confirm-order').addEventListener('click', openPaymentChoiceModal);
    if ($('btn-pay-cash')) {
      $('btn-pay-cash').addEventListener('click', submitCashOrder);
    }
    if ($('btn-pay-saspay')) {
      $('btn-pay-saspay').addEventListener('click', submitSasPayOrder);
    }
    if ($('btn-back-to-cart')) {
      $('btn-back-to-cart').addEventListener('click', () => {
        closeModal('payment-choice-modal');
        renderCartModal();
        openModal('cart-modal');
      });
    }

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

    subscribe(() => {
      state.restaurant = getRestaurant();
      state.plats = getPlats();
      renderHeader();
      renderMenu();
      renderCartBar();
      renderReorderBanner();
    });
  }

  /* ---- Installation de l'application (Android APK) ---- */
  let deferredInstallPrompt = null;

  function detectInstallEnv() {
    const ua = navigator.userAgent || '';
    const isNativeApk = /PetitDakarApp\//i.test(ua);
    const isStandalone =
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    return { isNativeApk, isStandalone };
  }

  function initInstallUi() {
    const env = detectInstallEnv();
    const welcomeBtn = $('btn-welcome-install');
    const headerBtn = $('btn-header-install');
    const welcomeLabel = $('welcome-install-label');
    const pwaBtn = $('btn-pwa-install-android');

    if (env.isNativeApk || env.isStandalone) {
      if (welcomeBtn) welcomeBtn.classList.add('hidden');
      if (headerBtn) headerBtn.classList.add('hidden');
      return;
    }

    if (welcomeLabel) {
      welcomeLabel.textContent = 'Installer l’app Android (APK)';
    }

    const openInstall = () => {
      if (pwaBtn) pwaBtn.classList.toggle('hidden', !deferredInstallPrompt);
      openModal('install-modal');
    };

    if (welcomeBtn) welcomeBtn.addEventListener('click', openInstall);
    if (headerBtn) headerBtn.addEventListener('click', openInstall);

    const apkBtn = $('btn-download-apk');
    if (apkBtn) {
      apkBtn.addEventListener('click', () => {
        showToast('Téléchargement de petit-dakar-vridi.apk lancé…');
      });
    }

    if (pwaBtn) {
      pwaBtn.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        try {
          const choice = await deferredInstallPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') {
            closeModal('install-modal');
            showToast('Installation lancée !');
          }
        } catch {
          // ignore
        }
        deferredInstallPrompt = null;
        pwaBtn.classList.add('hidden');
      });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (pwaBtn) pwaBtn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      if (welcomeBtn) welcomeBtn.classList.add('hidden');
      if (headerBtn) headerBtn.classList.add('hidden');
      closeModal('install-modal');
      showToast('Petit Dakar - Vridi est installé !');
    });

    if ('serviceWorker' in navigator && /^https?:/i.test(window.location.protocol)) {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* ignore */ });
    }
  }

  seedDemoOrderIfEmpty();
  state.tableNum = parseTableFromUrl();
  const urlMode = (new URLSearchParams(window.location.search).get('mode') || '').toLowerCase();
  if (urlMode === 'emporter') {
    state.orderMode = 'emporter';
    state.welcomeMode = 'emporter';
  } else if (urlMode === 'reservation' || urlMode === 'reserver') {
    state.welcomeMode = 'reservation';
  } else if (state.tableLocked) {
    // Si un QR Code de table a été scanné, on privilégie le mode Sur place
    state.orderMode = 'table';
    state.welcomeMode = 'table';
  }
  loadCart();
  renderHeader();
  renderCategories();
  renderMenu();
  renderCartBar();
  renderReorderBanner();
  bindEvents();
  initInstallUi();
  checkPendingSasPayReturn();
  initOrderReadyTracker();

  // Afficher le formulaire d'accueil (Sur place / À emporter / Réserver) à chaque ouverture
  const urlParams = new URLSearchParams(window.location.search);
  const isPaymentReturn =
    urlParams.get('paiement') === 'retour' ||
    Boolean(
      urlParams.get('paid_order') ||
      urlParams.get('oid') ||
      urlParams.get('order_id') ||
      urlParams.get('session_id') ||
      urlParams.get('checkout_session_id')
    );
  const SPLASH_SESSION_KEY = 'mqr_pdv_splash_seen_v1';
  const alreadySawSplash = (() => {
    try { return sessionStorage.getItem(SPLASH_SESSION_KEY) === '1'; } catch { return false; }
  })();
  const alreadyWelcomed = (() => {
    try { return sessionStorage.getItem(WELCOMED_SESSION_KEY) === '1'; } catch { return false; }
  })();
  const shouldOpenWelcome =
    !isPaymentReturn &&
    (!alreadyWelcomed || !state.clientName || urlMode === 'reservation' || urlMode === 'reserver' || urlMode === 'emporter');
  const welcomeInitialMode =
    urlMode === 'reserver' ? 'reservation' : (urlMode === 'reservation' || urlMode === 'emporter' ? urlMode : null);

  function revealNextScreen() {
    if (shouldOpenWelcome) {
      openWelcomeScreen(welcomeInitialMode, { autoFocus: false });
    } else {
      closeWelcomeScreen();
    }
    syncOverlayLock();
  }

  function initAstouIntroSplash() {
    const splash = $('astou-splash');
    if (!splash || isPaymentReturn || alreadySawSplash) {
      if (splash) splash.classList.add('hidden');
      revealNextScreen();
      return;
    }

    try { sessionStorage.setItem(SPLASH_SESSION_KEY, '1'); } catch { /* ignore */ }
    // Garder #welcome-screen masqué pendant le splash pour éviter toute superposition fantôme
    closeWelcomeScreen();
    syncOverlayLock();

    let closed = false;
    let timerId = null;

    function finish() {
      if (closed) return;
      closed = true;
      if (timerId) clearTimeout(timerId);
      document.removeEventListener('keydown', onKey);
      splash.classList.add('is-leaving');
      // Attendre la disparition complète du texte du splash (180ms) avant d'afficher l'écran suivant
      setTimeout(() => {
        revealNextScreen();
      }, 190);
      setTimeout(() => {
        splash.classList.add('hidden');
        syncOverlayLock();
      }, 420);
    }

    function onKey(ev) {
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Escape') {
        ev.preventDefault();
        finish();
      }
    }

    const enterBtn = $('astou-splash-enter');
    if (enterBtn) {
      enterBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        finish();
      });
    }
    splash.addEventListener('click', finish);
    document.addEventListener('keydown', onKey);
    timerId = setTimeout(finish, 2200);
  }

  initAstouIntroSplash();

  // Synchronisation silencieuse avec Supabase (prix, disponibilités, photos en direct)
  loadRemoteMenu().then((loaded) => {
    if (!loaded) return;
    state.restaurant = getRestaurant();
    state.plats = getPlats();
    renderHeader();
    renderCategories();
    renderMenu();
    renderCartBar();
    renderReorderBanner();
    if ($('welcome-screen') && !$('welcome-screen').classList.contains('hidden')) {
      renderWelcomeScreen();
    }
  });
})();
