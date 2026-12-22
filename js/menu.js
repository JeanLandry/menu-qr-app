/* ============================================================================
   Petit Dakar - Vridi — Menu QR + WhatsApp (Logique client mobile-first)
   - Détecte ?table=X, ?t=X ou /m/:slug/:table automatiquement
   - Supporte les variantes (portions / tailles) et l'accompagnement offert
   - Enregistre dans /admin et ouvre WhatsApp (+225 0172134141)
   ============================================================================ */

(() => {
  const {
    formatFCFA,
    getRestaurant,
    getCategories,
    loadRemoteMenu,
    applyTheme,
    getPlats,
    seedDemoOrderIfEmpty,
    createOrder,
    declarePayment,
    buildWhatsAppUrl,
    subscribe,
  } = window.AppStore;

  const CART_KEY_PREFIX = 'mqr_pdv_cart_table_';

  const state = {
    restaurant: getRestaurant(),
    plats: getPlats(),
    tableNum: 1,
    tableLocked: false,
    activeCategory: 'all',
    searchQuery: '',
    selectedVariant: {}, // { [platId]: variantId }
    selectedSide: {},    // { [platId]: 'Alloco' | ... }
    cart: {},            // { [cartKey]: { platId, variantId, side, quantite } }
    paymentMethod: 'wave', // 'wave' | 'orange_money' | 'especes'
    pendingOrder: null,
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
    document.title = `${state.restaurant.nom} — Table ${state.tableNum}`;
    $('brand-mark').textContent = getInitials(state.restaurant.nom);
    $('brand-name').textContent = state.restaurant.nom;
    $('brand-sub').textContent = state.restaurant.sousTitre || "Saveurs d'ici et d'ailleurs";
    $('table-badge-label').textContent = `Table ${state.tableNum}`;
    const badgeBtn = $('btn-table-badge');
    if (badgeBtn) {
      badgeBtn.disabled = state.tableLocked;
      badgeBtn.style.cursor = state.tableLocked ? 'default' : 'pointer';
      badgeBtn.setAttribute('aria-label', state.tableLocked ? `Table ${state.tableNum}` : 'Changer de numéro de table');
    }

    const infoHoraires = $('info-horaires');
    if (infoHoraires) infoHoraires.textContent = state.restaurant.horaires || 'Petit-déj 7h–10h · Déj & Dîner dès 11h';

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

  function renderCategories() {
    const nav = $('category-filters');
    const categories = getCategories();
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
    const sidesList = window.APP_CONFIG.accompagnementsOfferts || [];

    const filteredCategories = getCategories().filter(
      (c) => state.activeCategory === 'all' || c.id === state.activeCategory
    );

    const sectionsHtml = filteredCategories
      .map((cat) => {
        const dishes = state.plats.filter((p) => {
          if (p.categorie_id !== cat.id) return false;
          if (!query) return true;
          return (
            p.nom.toLowerCase().includes(query) ||
            (p.description || '').toLowerCase().includes(query) ||
            cat.nom.toLowerCase().includes(query)
          );
        });
        if (dishes.length === 0) return '';

        const cardsHtml = dishes
          .map((dish) => {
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
                        `<button type="button" class="variant-pill tabular ${activeVar && v.id === activeVar.id ? 'active' : ''}" data-var-plat="${dish.id}" data-var-id="${v.id}">${escapeHtml(v.label)} · ${formatFCFA(v.prix_fcfa).replace(' FCFA', '')}</button>`
                    )
                    .join('')}
                </div>`
              : '';

            const sideHtml = dish.accompagnementOffert && dish.disponible
              ? `<label class="side-row">
                  <span>Accomp. offert :</span>
                  <select class="side-select" data-side-plat="${dish.id}">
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
              ? `<button type="button" class="btn-add" data-add="${dish.id}">+ Ajouter</button>`
              : `<div class="stepper" role="group" aria-label="Quantité pour ${escapeHtml(dish.nom)}">
                   <button type="button" data-dec-key="${escapeHtml(currentKey)}" aria-label="Retirer">−</button>
                   <span class="tabular">${qty}</span>
                   <button type="button" data-inc-key="${escapeHtml(currentKey)}" aria-label="Ajouter">+</button>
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
          })
          .join('');

        return `
          <section aria-labelledby="heading-${cat.id}">
            <div class="section-heading">
              <div>
                <h2 id="heading-${cat.id}" class="section-title">${escapeHtml(cat.nom)}</h2>
                ${cat.groupe ? `<p class="section-sub">${escapeHtml(cat.groupe)}</p>` : ''}
              </div>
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

  function getAvailablePaymentMethods() {
    const r = state.restaurant || {};
    const list = [];
    if (r.wave_actif !== false) {
      list.push({
        id: 'wave',
        name: 'Wave',
        sub: 'Paiement mobile direct',
        badge: 'W',
      });
    }
    if (r.om_actif !== false) {
      list.push({
        id: 'orange_money',
        name: 'Orange Money',
        sub: 'Paiement mobile direct',
        badge: 'OM',
      });
    }
    list.push({
      id: 'especes',
      name: 'À la table / WhatsApp',
      sub: 'Paiement espèces à la réception',
      badge: 'WA',
    });
    return list;
  }

  function renderPaymentMethods() {
    const listEl = $('payment-method-list');
    if (!listEl) return;
    const methods = getAvailablePaymentMethods();
    if (!methods.some((m) => m.id === state.paymentMethod)) {
      state.paymentMethod = methods[0].id;
    }

    listEl.innerHTML = methods
      .map(
        (m) => `
        <button
          type="button"
          class="pay-method-card is-${m.id} ${state.paymentMethod === m.id ? 'active' : ''}"
          data-pay-method="${m.id}"
          role="radio"
          aria-checked="${state.paymentMethod === m.id ? 'true' : 'false'}"
        >
          <span class="pay-method-icon">${escapeHtml(m.badge)}</span>
          <span class="pay-method-meta">
            <strong>${escapeHtml(m.name)}</strong>
            <span>${escapeHtml(m.sub)}</span>
          </span>
          <span class="pay-method-radio" aria-hidden="true"></span>
        </button>
      `
      )
      .join('');

    listEl.querySelectorAll('[data-pay-method]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.paymentMethod = btn.dataset.payMethod;
        renderPaymentMethods();
        updateConfirmButtonLabel();
      });
    });

    updateConfirmButtonLabel();
  }

  function updateConfirmButtonLabel() {
    const btn = $('btn-confirm-order');
    if (!btn) return;
    btn.classList.remove('is-wave', 'is-om');
    if (state.paymentMethod === 'wave') {
      btn.classList.add('is-wave');
      btn.innerHTML = 'Payer avec Wave';
    } else if (state.paymentMethod === 'orange_money') {
      btn.classList.add('is-om');
      btn.innerHTML = 'Payer avec Orange Money';
    } else {
      btn.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
        </svg>
        Commander sur WhatsApp
      `;
    }
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(String(text));
      showToast(successMsg);
    } catch {
      showToast(String(text));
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

    renderPaymentMethods();
  }

  function openPaymentModal(order) {
    state.pendingOrder = order;
    const r = state.restaurant || {};
    const isWave = order.mode_paiement === 'wave';
    const amountNum = Math.round(Number(order.total_fcfa) || 0);
    const head = $('pay-modal-head');
    head.classList.toggle('is-wave', isWave);
    head.classList.toggle('is-om', !isWave);

    $('pay-modal-title').textContent = isWave ? 'Paiement Wave' : 'Paiement Orange Money';
    $('pay-modal-sub').textContent = `Commande #${order.numero_commande} · Table ${order.table_num}`;
    $('pay-modal-amount').textContent = formatFCFA(amountNum);
    $('pay-modal-ref').textContent = order.reference_paiement || `PD-T${order.table_num}-${order.numero_commande}`;
    $('pay-tx-ref').value = '';

    const box = $('pay-provider-box');
    if (isWave) {
      const waveNum = (r.wave_numero || r.telephone || '07 00 99 18 38').trim();
      const rawLink = (r.wave_lien_marchand || '').trim();
      let waveUrl = '';
      if (/^https?:\/\//i.test(rawLink)) {
        try {
          const u = new URL(rawLink);
          if (!u.searchParams.has('amount')) u.searchParams.set('amount', String(amountNum));
          waveUrl = u.toString();
        } catch {
          waveUrl = rawLink;
        }
      }
      box.innerHTML = `
        ${
          waveUrl
            ? `<a href="${escapeHtml(waveUrl)}" target="_blank" rel="noopener noreferrer" class="pay-launch-btn is-wave">
                 Ouvrir Wave &amp; payer ${formatFCFA(amountNum)}
               </a>`
            : ''
        }
        <div class="pay-info-line">
          <div>
            <span class="pay-info-label">Numéro Wave du restaurant</span>
            <strong class="pay-info-val tabular">${escapeHtml(waveNum)}</strong>
          </div>
          <button type="button" class="pay-copy-btn" data-copy-val="${escapeHtml(waveNum.replace(/\s+/g, ''))}">Copier</button>
        </div>
        <div class="pay-info-line">
          <div>
            <span class="pay-info-label">Montant exact</span>
            <strong class="pay-info-val tabular">${amountNum} FCFA</strong>
          </div>
          <button type="button" class="pay-copy-btn" data-copy-val="${amountNum}">Copier</button>
        </div>
        <p class="pay-steps">
          Ouvrez votre application <strong>Wave</strong>, envoyez <strong>${formatFCFA(amountNum)}</strong> au numéro ci-dessus${waveUrl ? ' ou utilisez le bouton direct' : ''}, puis appuyez sur <strong>« J’ai payé »</strong>.
        </p>
      `;
    } else {
      const omNum = (r.om_numero || r.telephone || '07 00 99 18 38').trim();
      const rawUssd = (r.om_code_ussd || '').trim();
      const resolvedUssd = rawUssd
        ? rawUssd.replace(/\{montant\}|\{amount\}/gi, String(amountNum))
        : '';
      const ussdHref = resolvedUssd
        ? `tel:${resolvedUssd.replace(/#/g, '%23')}`
        : 'tel:%23144%23';

      box.innerHTML = `
        <a href="${ussdHref}" class="pay-launch-btn is-om">
          ${resolvedUssd ? `Composer ${escapeHtml(resolvedUssd)}` : 'Ouvrir Orange Money (#144#)'}
        </a>
        <div class="pay-info-line">
          <div>
            <span class="pay-info-label">Numéro Orange Money</span>
            <strong class="pay-info-val tabular">${escapeHtml(omNum)}</strong>
          </div>
          <button type="button" class="pay-copy-btn" data-copy-val="${escapeHtml(omNum.replace(/\s+/g, ''))}">Copier</button>
        </div>
        <div class="pay-info-line">
          <div>
            <span class="pay-info-label">Montant exact</span>
            <strong class="pay-info-val tabular">${amountNum} FCFA</strong>
          </div>
          <button type="button" class="pay-copy-btn" data-copy-val="${amountNum}">Copier</button>
        </div>
        <p class="pay-steps">
          Validez votre transfert <strong>Orange Money</strong> de <strong>${formatFCFA(amountNum)}</strong>, saisissez l’ID reçu par SMS si vous l’avez, puis confirmez ci-dessous.
        </p>
      `;
    }

    box.querySelectorAll('[data-copy-val]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copyVal, 'Copié !'));
    });

    openModal('payment-modal');
  }

  function showConfirmModal(order) {
    const waUrl = buildWhatsAppUrl(order, state.restaurant);
    state.lastOrder = order;
    state.lastWhatsAppUrl = waUrl;

    $('confirm-order-num').textContent = `Commande #${order.numero_commande} · Table ${order.table_num}`;
    $('confirm-order-total').textContent = formatFCFA(order.total_fcfa);

    const badge = $('confirm-pay-badge');
    if (badge) {
      badge.classList.remove('hidden', 'is-wave', 'is-om', 'is-table');
      if (order.mode_paiement === 'wave') {
        badge.classList.add('is-wave');
        badge.textContent = `Wave · Réf. ${order.reference_paiement || ''}${order.transaction_ref ? ` · ID ${order.transaction_ref}` : ''}`;
      } else if (order.mode_paiement === 'orange_money') {
        badge.classList.add('is-om');
        badge.textContent = `Orange Money · Réf. ${order.reference_paiement || ''}${order.transaction_ref ? ` · ID ${order.transaction_ref}` : ''}`;
      } else {
        badge.classList.add('is-table');
        badge.textContent = 'Paiement à la table (Espèces)';
      }
    }

    $('confirm-wa-link').href = waUrl;
    openModal('confirm-modal');
    window.open(waUrl, '_blank', 'noopener,noreferrer');
  }

  async function finalizeMobilePayment(fallbackToTable = false) {
    if (!state.pendingOrder) return;
    const btn = fallbackToTable ? $('btn-pay-fallback-table') : $('btn-pay-confirm-sent');
    btn.disabled = true;
    try {
      const updated = await declarePayment(state.pendingOrder, {
        transactionRef: fallbackToTable ? '' : $('pay-tx-ref').value.trim(),
        modePaiement: fallbackToTable ? 'especes' : state.pendingOrder.mode_paiement,
      });
      state.pendingOrder = null;
      closeModal('payment-modal');
      showConfirmModal(updated);
    } finally {
      btn.disabled = false;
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
        modePaiement: state.paymentMethod,
      });

      state.cart = {};
      saveCart();
      $('order-note').value = '';
      renderMenu();
      renderCartBar();
      closeModal('cart-modal');

      if (order.mode_paiement === 'wave' || order.mode_paiement === 'orange_money') {
        openPaymentModal(order);
      } else {
        showConfirmModal(order);
      }
    } catch (err) {
      showToast(err.message || 'Impossible d’enregistrer la commande');
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalLabel;
    }
  }

  function bindEvents() {
    $('btn-table-badge').addEventListener('click', () => {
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

    $('btn-confirm-order').addEventListener('click', submitOrder);
    $('btn-pay-confirm-sent').addEventListener('click', () => finalizeMobilePayment(false));
    $('btn-pay-fallback-table').addEventListener('click', () => finalizeMobilePayment(true));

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
    });
  }

  seedDemoOrderIfEmpty();
  state.tableNum = parseTableFromUrl();
  loadCart();
  renderHeader();
  renderCategories();
  renderMenu();
  renderCartBar();
  bindEvents();

  // Synchronisation silencieuse avec Supabase (prix, disponibilités, photos, paiements en direct)
  loadRemoteMenu().then((loaded) => {
    if (!loaded) return;
    state.restaurant = getRestaurant();
    state.plats = getPlats();
    renderHeader();
    renderCategories();
    renderMenu();
    renderCartBar();
  });
})();
