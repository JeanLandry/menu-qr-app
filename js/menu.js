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
    buildWhatsAppUrl,
    subscribe,
  } = window.AppStore;

  const CART_KEY_PREFIX = 'mqr_pdv_cart_table_';
  const CLIENT_NAME_KEY = 'mqr_pdv_client_name_v1';
  const WELCOMED_SESSION_KEY = 'mqr_pdv_welcomed_v1';

  const state = {
    restaurant: getRestaurant(),
    plats: getPlats(),
    tableNum: 1,
    tableLocked: false,
    clientName: (() => {
      try { return localStorage.getItem(CLIENT_NAME_KEY) || ''; } catch { return ''; }
    })(),
    activeCategory: 'all',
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

  function renderCartModal() {
    const { items, total } = getCartTotals();
    $('cart-modal-title').textContent = `Votre commande · Table ${state.tableNum}`;
    $('cart-modal-total').textContent = formatFCFA(total);
    const clientLbl = $('cart-client-label');
    if (clientLbl) {
      clientLbl.textContent = state.clientName
        ? `${state.clientName} · Table ${state.tableNum}`
        : `Table ${state.tableNum}`;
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
      select.innerHTML = Array.from({ length: maxTables }, (_, i) => i + 1)
        .map((n) => `<option value="${n}" ${n === state.tableNum ? 'selected' : ''}>Table ${n}</option>`)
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
  }

  function openWelcomeScreen() {
    const screen = $('welcome-screen');
    if (!screen) return;
    renderWelcomeScreen();
    $('welcome-error').classList.add('hidden');
    screen.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setTimeout(() => {
      const nameInput = $('welcome-name');
      if (nameInput) nameInput.focus();
    }, 60);
  }

  function closeWelcomeScreen() {
    const screen = $('welcome-screen');
    if (!screen) return;
    screen.classList.add('hidden');
    if (!document.querySelector('.modal-backdrop.open')) {
      document.body.style.overflow = '';
    }
  }

  function handleWelcomeSubmit(e) {
    e.preventDefault();
    const errEl = $('welcome-error');
    const nameVal = ($('welcome-name').value || '').trim();
    const maxTables = Number(state.restaurant.nb_tables) || 20;
    const rawTable = state.tableLocked ? state.tableNum : Number($('welcome-table').value);

    if (nameVal.length < 2) {
      errEl.textContent = 'Veuillez renseigner votre nom (au moins 2 lettres).';
      errEl.classList.remove('hidden');
      $('welcome-name').focus();
      return;
    }
    if (!Number.isInteger(rawTable) || rawTable < 1 || rawTable > maxTables) {
      errEl.textContent = `Veuillez choisir une table valide (1 à ${maxTables}).`;
      errEl.classList.remove('hidden');
      return;
    }

    errEl.classList.add('hidden');
    state.clientName = nameVal;
    try {
      localStorage.setItem(CLIENT_NAME_KEY, nameVal);
      sessionStorage.setItem(WELCOMED_SESSION_KEY, '1');
    } catch {
      // ignorer si stockage bloqué
    }

    if (!state.tableLocked) {
      setTableNumber(rawTable);
    } else {
      renderHeader();
      renderCartBar();
    }

    if ($('cart-modal').classList.contains('open')) {
      renderCartModal();
    }
    closeWelcomeScreen();
    showToast(`Bienvenue ${nameVal} · Table ${state.tableNum}`);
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

    if (!state.clientName || state.clientName.trim().length < 2) {
      closeModal('cart-modal');
      openWelcomeScreen();
      return;
    }

    const btn = $('btn-confirm-order');
    btn.disabled = true;
    const originalLabel = btn.innerHTML;
    btn.textContent = 'Enregistrement…';

    try {
      const order = await createOrder({
        tableNum: state.tableNum,
        items,
        noteClient: $('order-note').value,
        clientName: state.clientName,
      });

      const waUrl = buildWhatsAppUrl(order, state.restaurant);
      state.lastOrder = order;
      state.lastWhatsAppUrl = waUrl;

      state.cart = {};
      saveCart();
      $('order-note').value = '';
      renderMenu();
      renderCartBar();
      closeModal('cart-modal');

      $('confirm-order-num').textContent = state.clientName
        ? `Merci ${state.clientName} ! Commande #${order.numero_commande} · Table ${order.table_num}`
        : `Commande #${order.numero_commande} · Table ${order.table_num}`;
      $('confirm-order-total').textContent = formatFCFA(order.total_fcfa);
      $('confirm-wa-link').href = waUrl;
      openModal('confirm-modal');

      window.open(waUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err.message || 'Impossible d’enregistrer la commande');
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalLabel;
    }
  }

  function bindEvents() {
    const welcomeForm = $('welcome-form');
    if (welcomeForm) {
      welcomeForm.addEventListener('submit', handleWelcomeSubmit);
    }

    const editClientBtn = $('btn-edit-client');
    if (editClientBtn) {
      editClientBtn.addEventListener('click', () => {
        openWelcomeScreen();
      });
    }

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

  // Afficher le formulaire Nom & Numéro de table à chaque ouverture de l'application
  const alreadyWelcomed = (() => {
    try { return sessionStorage.getItem(WELCOMED_SESSION_KEY) === '1'; } catch { return false; }
  })();
  if (!alreadyWelcomed || !state.clientName) {
    openWelcomeScreen();
  } else {
    closeWelcomeScreen();
  }

  // Synchronisation silencieuse avec Supabase (prix, disponibilités, photos en direct)
  loadRemoteMenu().then((loaded) => {
    if (!loaded) return;
    state.restaurant = getRestaurant();
    state.plats = getPlats();
    renderHeader();
    renderCategories();
    renderMenu();
    renderCartBar();
    if ($('welcome-screen') && !$('welcome-screen').classList.contains('hidden')) {
      renderWelcomeScreen();
    }
  });
})();
