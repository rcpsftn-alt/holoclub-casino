// HoloClub — interface. JavaScript natif, aucune librairie.
const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');
const TIER = { C: 'Commune', U: 'Peu commune', R: 'Rare', H: 'Holo', X: 'Ultra rare' };
const fmt = n => (n == null ? '—' : n.toLocaleString('fr-FR'));
// Probabilité -> « 1 sur N » (ou « garantie »)
function fmtOdds(p) {
  if (!p) return '—';
  if (p >= 0.995) return 'dans chaque booster';
  const n = 1 / p;
  return `1 booster sur ${n < 10 ? n.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : fmt(Math.round(n))}`;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const state = { me: null, config: {}, sets: [], shopSerie: null, shopSearch: '', convert: { rate: 20, min: 20 }, dailyPoke: 0, binderSet: null, filter: 'all', shown: { coins: 0, pokepieces: 0 } };

// Deux monnaies : coins = CasinoCoins (casino Discord), pokepieces = Poképièces (boosters)
const CUR = {
  coins: { label: 'CasinoCoins', icon: 'C', cls: 'cc' },
  pokepieces: { label: 'Poképièces', icon: 'P', cls: 'pp' },
};
// Prix Cardmarket (tendance, en euros)
const euro = n => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const packWorth = cards => { const t = cards.reduce((s, c) => s + (c.price || 0), 0); return t ? ` · valeur <b class="worth">${euro(t)}</b>` : ''; };
const coinIcon = (key, small = false) => `<span class="coin ${CUR[key].cls}${small ? ' sm' : ''}">${CUR[key].icon}</span>`;

// ---------- API ----------
async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.me) { state.me = null; render(); }
    throw new Error(data.error || 'Erreur');
  }
  return data;
}

function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 3200);
}

// ---------- Soldes (animés, mis à jour en direct par le bot Discord) ----------
function setBalance(key, value) {
  if (value === undefined) return;
  const from = state.shown[key];
  state.me[key] = value;
  const el = $(`#val-${key}`);
  if (value === null) { // casino injoignable
    state.shown[key] = null;
    if (el) el.textContent = '—';
    refreshConvert();
    return;
  }
  if (!el || from === null) { state.shown[key] = value; if (el) el.textContent = fmt(value); refreshBuyButtons(); refreshConvert(); return; }
  if (from === value) return;
  const pill = el.closest('.coins');
  pill.classList.remove('bump'); void pill.offsetWidth; pill.classList.add('bump');
  const start = performance.now();
  const step = now => {
    const k = Math.min(1, (now - start) / 600);
    const v = Math.round(from + (value - from) * (1 - (1 - k) ** 3));
    el.textContent = fmt(v);
    state.shown[key] = v;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  refreshBuyButtons();
  refreshConvert();
}

let events;
function listen() {
  events?.close();
  events = new EventSource('/api/events');
  events.onmessage = e => {
    const d = JSON.parse(e.data);
    if (!state.me) return;
    if (d.freePacks !== undefined && d.freePacks > (state.me.freePacks || 0) && !document.hidden) toast(`🎁 +${d.freePacks - (state.me.freePacks || 0)} booster(s) gratuit(s) !`);
    syncFree(d);
    if (d.tradesPending !== undefined && d.tradesPending !== state.me.tradesPending) {
      if (d.tradesPending > (state.me.tradesPending || 0) && !document.hidden) toast('⇄ Nouvelle proposition d\'échange !');
      state.me.tradesPending = d.tradesPending;
      const b = $('#trade-badge');
      if (b) { b.hidden = !d.tradesPending; b.textContent = d.tradesPending || ''; }
      if (route() === 'echanges') viewTrades();
    }
    for (const key of ['coins', 'pokepieces']) {
      if (d[key] === undefined || d[key] === state.me[key]) continue;
      const diff = d[key] - state.me[key];
      if (diff > 0 && !document.hidden) toast(`+${fmt(diff)} ${CUR[key].label}`);
      setBalance(key, d[key]);
    }
    if (d.nextDailyPoke !== undefined) state.me.nextDailyPoke = d.nextDailyPoke;
  };
}

// ---------- Cartes ----------
function cardHTML(c, { missing = false, qty = 0, isNew = false, low = false, dim = false, locked = false, price = false } = {}) {
  if (missing && !c.image) return `<div class="card missing"><span class="num">${esc(c.number)}</span></div>`;
  const inner = c.image && !c.noImage
    ? `<img src="${esc(c.image)}/${low ? 'low' : 'high'}.webp" alt="${esc(c.name)}" loading="lazy" decoding="async" draggable="false" data-name="${esc(c.name)}" data-num="${esc(c.number)}" data-rarity="${esc(c.rarity)}">`
    : placeholder(c);
  return `<div class="card tier-${c.tier}${dim || missing ? ' dim' : ''}">${inner}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}${isNew ? '<span class="new-badge">NEW</span>' : ''}${locked ? '<span class="lock-badge" title="Verrouillée">🔒</span>' : ''}${price && c.price ? `<span class="price-tag">${euro(c.price)}</span>` : ''}</div>`;
}
function placeholder(c) {
  return `<div class="ph"><b>${esc(c.name)}</b><div class="ph-ball"></div><small><span>${esc(c.rarity)}</span><span>#${esc(c.number)}</span></small></div>`;
}
// Image introuvable : on affiche une carte de remplacement
document.addEventListener('error', e => {
  const img = e.target;
  // Logo d'extension introuvable : on affiche le nom à la place
  if (img.tagName === 'IMG' && (img.classList.contains('set-logo') || img.classList.contains('pack-logo'))) {
    img.outerHTML = `<div class="${img.classList.contains('set-logo') ? 'set-name-big' : 'pack-name'}">${esc(img.alt || '')}</div>`;
    return;
  }
  if (img.tagName === 'IMG' && img.parentElement?.classList.contains('card')) {
    // Coupure passagère (souvent sur un x10, 50 images d'un coup) : on réessaie avant d'abandonner
    const tries = Number(img.dataset.tries || 0);
    if (tries < 3) {
      img.dataset.tries = tries + 1;
      const base = img.src.split('?')[0];
      // 3e essai : la petite image si la grande refuse de venir
      const src = tries === 2 ? base.replace('/high.webp', '/low.webp') : `${base}?r=${tries + 1}`;
      setTimeout(() => { if (img.isConnected) img.src = src; }, 700 * (tries + 1));
      return;
    }
    img.outerHTML = placeholder({ name: img.dataset.name, number: img.dataset.num, rarity: img.dataset.rarity });
  }
}, true);

// ---------- Rendu ----------
const ICONS = {
  shop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M5 8h14M10 3l-1 5M14 3l1 5"/></svg>',
  binder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>',
  mission: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>',
  trade: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h13l-4-4M17 17H4l4 4"/></svg>',
  games: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="12" rx="5"/><path d="M7 11v4M5 13h4"/><circle cx="16" cy="12" r=".6" fill="currentColor"/><circle cx="18" cy="14.5" r=".6" fill="currentColor"/></svg>',
  board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>',
};
const LOGO = '<svg class="logo-mark" viewBox="0 0 64 64"><use href="#mark"/></svg>';
const DEFS = `<svg width="0" height="0" style="position:absolute"><defs>
  <linearGradient id="holoStroke" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cf7ff"/><stop offset=".5" stop-color="#b98cff"/><stop offset="1" stop-color="#ff8fd0"/></linearGradient>
  <symbol id="mark" viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="url(#holoStroke)" stroke-width="5"/><path d="M12 32h40" stroke="url(#holoStroke)" stroke-width="5"/><circle cx="32" cy="32" r="6" fill="#0b0d1a" stroke="url(#holoStroke)" stroke-width="4"/></symbol>
</defs></svg>`;

// Étiquette d'un profil, couleur choisie par l'admin (rouge par défaut)
const BADGE_COLORS = ['#e0213a', '#ff7a1a', '#f5b700', '#22b455', '#14b8c4', '#2f6bff', '#8b5cf6', '#e83e9a', '#6b7280', '#111827'];
const badgeHTML = (text, color, sm) => `<span class="badge-flag${sm ? ' sm' : ''}"${color ? ` style="--fc:${esc(color)}"` : ''}>${esc(text)}</span>`;
// Personnalisation du profil (mêmes listes que le serveur)
const PROFILE_COLORS = { violet: '#8b5cf6', bleu: '#2f6bff', cyan: '#14b8c4', vert: '#22b455', jaune: '#f5c400', orange: '#ff7a1a', rouge: '#e0213a', rose: '#e83e9a', or: '#d4a017', argent: '#a8b3c7' };
const PROFILE_BANNERS = { aucune: 'Aucune', holo: 'Holo', nuit: 'Nuit', feu: 'Feu', ocean: 'Océan', foret: 'Forêt', aurore: 'Aurore', galaxie: 'Galaxie', or: 'Or' };
const PROFILE_TYPES = ['Plante', 'Feu', 'Eau', 'Électrik', 'Psy', 'Combat', 'Ténèbres', 'Acier', 'Fée', 'Dragon', 'Normal', 'Glace', 'Poison', 'Sol', 'Vol', 'Insecte', 'Roche', 'Spectre'];
const TYPE_EMOJI = { Plante: '🌿', Feu: '🔥', Eau: '💧', Électrik: '⚡', Psy: '🔮', Combat: '🥊', Ténèbres: '🌑', Acier: '⚙️', Fée: '🧚', Dragon: '🐉', Normal: '⚪', Glace: '❄️', Poison: '☠️', Sol: '⛰️', Vol: '🪶', Insecte: '🐛', Roche: '🪨', Spectre: '👻' };

function avatarHTML(u, cls = 'avatar') {
  if (u.avatar) return `<img class="${cls}" src="${esc(u.avatar)}" alt="">`;
  return `<span class="${cls}" style="display:inline-grid;place-items:center;font-weight:900">${esc((u.name || '?')[0].toUpperCase())}</span>`;
}

function route() { return (location.hash.replace('#/', '') || 'boutique'); }

function render() {
  if (!state.me) return renderLogin();
  const r = route();
  app.innerHTML = `${DEFS}
    <header class="topbar">
      <div class="logo">${LOGO}<span>HoloClub</span></div>
      <div class="top-right">
        <div class="balances">
          <div class="coins pp" title="Poképièces : pour ouvrir des boosters">${coinIcon('pokepieces')}<span id="val-pokepieces">${fmt(state.shown.pokepieces)}</span></div>
          <div class="coins cc" title="CasinoCoins : les jetons du casino Discord">${coinIcon('coins')}<span id="val-coins">${fmt(state.shown.coins)}</span></div>
        </div>
        <a class="avatar-btn" href="#/profil/${state.me.id}" title="Mon profil">${avatarHTML(state.me)}</a>
      </div>
    </header>
    <nav class="tabbar">
      ${[['boutique', 'Boutique', 'shop'], ['classeur', 'Classeur', 'binder'], ['echanges', 'Échanges', 'trade'], ['missions', 'Missions', 'mission'], ['jeux', 'Jeux', 'games'], ['classement', 'Classement', 'board'],
        ...(state.me.isAdmin ? [['admin', 'Admin', 'admin']] : [])]
        .map(([k, l, i]) => `<a href="#/${k}" class="tab ${(r.split('/')[0] === 'encheres' ? 'echanges' : r.split('/')[0]) === k ? 'active' : ''}" style="text-decoration:none">${ICONS[i]}${l}${k === 'echanges' ? `<span class="tab-badge" id="trade-badge" ${state.me.tradesPending ? '' : 'hidden'}>${state.me.tradesPending || ''}</span>` : ''}${k === 'missions' ? `<span class="tab-badge" id="mission-badge" ${state.claimable ? '' : 'hidden'}>${state.claimable || ''}</span>` : ''}</a>`).join('')}
    </nav>
    <main id="view"></main>`;
  setBalance('coins', state.me.coins);
  setBalance('pokepieces', state.me.pokepieces);
  const [page, arg] = r.split('/');
  if (page === 'profil') return viewProfile(Number(arg) || state.me.id);
  if (page === 'echange' && arg) return viewTradeBuilder(Number(arg));
  ({ boutique: viewShop, classeur: viewBinder, echanges: viewTrades, encheres: viewAuctions, missions: viewMissions, jeux: viewGames, classement: viewBoard, ...(state.me.isAdmin ? { admin: viewAdmin } : {}) }[page] || viewShop)();
}

function renderLogin() {
  const err = new URLSearchParams(location.search).get('erreur');
  app.innerHTML = `${DEFS}
    <div class="login"><div class="login-box">
      <div class="logo">${LOGO}<span>HoloClub</span></div>
      <div class="login-fan"><div class="mini"></div><div class="mini"></div><div class="mini"></div></div>
      <p>Ouvre des boosters Pokémon avec tes Poképièces.<br>Tu joues au casino Discord ? Convertis tes CasinoCoins ici.</p>
      ${state.config.discordLogin ? `<a class="btn btn-discord" href="/auth/discord" style="text-decoration:none">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M20.3 4.4A19.6 19.6 0 0 0 15.4 3l-.6 1.3a18 18 0 0 0-5.6 0L8.6 3a19.6 19.6 0 0 0-4.9 1.5C.6 9.1-.3 13.7.1 18.2a19.8 19.8 0 0 0 6 3l1.3-2.1a12.8 12.8 0 0 1-2-1l.5-.4a14.1 14.1 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a19.7 19.7 0 0 0 6-3c.5-5.2-.8-9.8-3.6-13.8zM8.5 15.5c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4zm7 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4z"/></svg>
        Se connecter avec Discord</a>` : '<p class="small">Connexion Discord pas encore configurée sur le serveur.</p>'}
      ${err ? '<p class="small" style="color:#ff8fa8;margin-top:14px">La connexion a échoué, réessaie.</p>' : ''}
      ${state.config.devLogin ? `<form class="dev-login" onsubmit="location.href='/auth/dev?name='+encodeURIComponent(this.n.value);return false">
        <input name="n" placeholder="Pseudo de test" maxlength="32" required><button class="btn">Test</button></form>
        <p class="small">Mode test actif (DEV_LOGIN=1)</p>` : ''}
    </div></div>`;
}

// ---------- Boutique ----------
async function viewShop() {
  const v = $('#view');
  v.innerHTML = `<h1>Boutique</h1><p class="sub">Choisis une extension et ouvre un booster avec tes Poképièces.</p>
    <div id="events"></div>
    <div class="shop-events"><div id="hunt"></div><div id="theme"></div><div id="mystery"></div></div>
    <div class="shop-status"><div id="gold"></div><div id="pocket"></div><div id="free"></div></div>
    <div class="shop-tools">
      <input id="shop-search" type="search" placeholder="Chercher une extension…" value="${esc(state.shopSearch)}" aria-label="Chercher une extension">
      <div id="series" class="chips"></div>
    </div>
    <div id="sets" class="sets"></div>
    <div id="convert" class="shop-convert"></div>
    <h2>Dernières belles cartes</h2><div id="feed" class="feed"></div>`;
  const [{ sets, convert, dailyPoke, mystery, favorites, events = [] }, feed] = await Promise.all([api('/api/sets'), api('/api/feed')]);
  state.feed = feed;
  Object.assign(state, { sets, convert, dailyPoke, mystery, events, favs: new Set(favorites) });
  renderEvents();
  // Lien « Ouvrir ce booster » depuis une carte : on affiche la série de l'extension
  const go = state.goSet && sets.find(s => s.id === state.goSet);
  if (go) { state.shopSerie = go.serie; state.shopSearch = ''; $('#shop-search').value = ''; }
  if (state.shopSerie === 'fav' && !state.favs.size) state.shopSerie = null;
  state.shopSerie ||= state.favs.size ? 'fav' : sets[0]?.serie || 'all';
  renderFree();
  renderConvert();
  renderSeries();
  renderGold(); renderPocket();
  api('/api/theme').then(t => { state.theme = t; renderTheme(); }).catch(() => {});
  api('/api/hunt').then(h => { state.hunt = h; renderHunt(); }).catch(() => {});
  renderSets();
  renderMystery();
  if (go) {
    state.goSet = null;
    const art = document.getElementById(`set-${go.id}`);
    if (art) { art.scrollIntoView({ behavior: 'smooth', block: 'center' }); art.classList.add('set-flash'); setTimeout(() => art.classList.remove('set-flash'), 2600); }
  }
  $('#shop-search').addEventListener('input', e => { state.shopSearch = e.target.value; renderSeries(); renderSets(); });
  $('#feed').innerHTML = feed.length
    ? feed.map((c, i) => `<button class="feed-item" data-action="zoom-feed" data-i="${i}">${cardHTML(c, { low: true })}<b>${esc(c.name)}</b>par <a href="#/profil/${c.byId}" class="plink">${esc(c.by)}</a></button>`).join('')
    : '<p class="empty">Personne n\'a encore tiré de grosse carte. À toi de jouer !</p>';
}

// ---------- Événements temporaires (lancés par un admin) ----------
function renderEvents() {
  const el = $('#events');
  if (!el) return;
  el.innerHTML = (state.events || []).filter(e => e.endsAt > Date.now()).map(e => `<div class="event-box ev-${esc(e.kind)}">
    <div class="event-ico">${e.emoji}</div>
    <div class="event-text"><small>ÉVÉNEMENT · ENCORE ${esc(dur(e.endsAt - Date.now()).toUpperCase())}</small><b>${esc(e.label)}${e.setName ? ` · ${esc(e.setName)}` : ''}</b>
      <span>${esc(e.desc)} ${e.setName ? `sur ${esc(e.setName)}` : 'sur toutes les extensions'}${e.kind === 'promo' && !e.setName ? ' (sauf le booster Mystère)' : ''}</span></div>
    ${e.setId ? `<button class="btn btn-holo" data-action="set-shop" data-set="${esc(e.setId)}">Y aller</button>` : ''}
  </div>`).join('');
}

// Boosters Pocket offerts (cadeau d'arrivée) : seulement sur les extensions TCG Pocket, utilisés avant les gratuits
// + boosters offerts sur une extension précise (airdrop), utilisés en premier
const pocketFor = s => (s?.serie === 'tcgp' ? state.me.pocketPacks || 0 : 0) + (state.me.setPacks?.[s?.id] || 0);

// Bouton d'achat : gratuit tant qu'il reste des boosters gratuits, sinon en Poképièces
function buyButton(s) {
  const pk = pocketFor(s);
  if (pk > 0) {
    return `<button class="btn btn-gold btn-pocket" data-action="open" data-set="${esc(s.id)}" data-free="1">
      Booster offert<small>🎉 ${pk} restant${pk > 1 ? 's' : ''}</small></button>`;
  }
  if (state.me.freePacks > 0) {
    return `<button class="btn btn-gold" data-action="open" data-set="${esc(s.id)}" data-free="1">
      Booster gratuit<small>🎁 ${state.me.freePacks} restant${state.me.freePacks > 1 ? 's' : ''}</small></button>`;
  }
  const promo = s.pack.basePrice > s.pack.price ? `<s>${fmt(s.pack.basePrice)}</s> ` : '';
  return `<button class="btn btn-holo" data-action="open" data-set="${esc(s.id)}" data-price="${s.pack.price}">
    Ouvrir un booster<small>${promo}${coinIcon('pokepieces')}${fmt(s.pack.price)}</small></button>`;
}

// ---------- Booster du jour (un seul Pokémon, toutes extensions) ----------
function renderTheme() {
  const el = $('#theme'), t = state.theme;
  if (!el || !t) return;
  const h = Math.floor(t.resetIn / 3_600_000), m = Math.floor(t.resetIn / 60_000) % 60;
  el.innerHTML = `<div class="theme-box">
    <div class="theme-covers">${t.covers.map(src => `<img src="${esc(src)}/low.webp" alt="" loading="lazy">`).join('')}</div>
    <div class="theme-text"><small>BOOSTER DU JOUR · GRATUIT</small><b>${esc(t.name)}</b>
      <span>${t.size} cartes de ${esc(t.name)} prises dans toutes les extensions (${fmt(t.total)} possibles) · la dernière holo ou mieux</span></div>
    ${state.me.themeAvailable ? '<button class="btn btn-gold" data-action="open-theme">Ouvrir</button>'
      : `<button class="btn" disabled>Demain · ${h} h ${String(m).padStart(2, '0')}</button>`}
  </div>`;
}

// ---------- Chasse de la semaine ----------
function renderHunt() {
  const el = $('#hunt'), h = state.hunt;
  if (!el || !h?.card) return;
  const c = h.card;
  const d = Math.floor(h.endsIn / 86_400_000), hr = Math.floor(h.endsIn / 3_600_000) % 24;
  const prize = `+${fmt(h.reward.pp)} ${coinIcon('pokepieces', true)} et ${h.reward.gold} booster doré`;
  el.innerHTML = `<div class="hunt-box${h.winner ? ' hunt-done' : ''}">
    <button class="hunt-card" data-action="zoom-hunt" title="Voir la carte">${cardHTML(c, { low: true })}</button>
    <div class="hunt-text"><small>🎯 CHASSE DE LA SEMAINE</small><b>${esc(c.name)}</b>
      <span>${esc(c.setName)} · ${esc(c.classLabel)} · environ 1 booster sur ${fmt(Math.round(1 / c.odds))}</span>
      ${h.winner ? `<span class="hunt-win">🏆 Trouvée par <a class="plink" href="#/profil/${h.winner.id}">${esc(h.winner.name)}</a> · nouvelle chasse lundi</span>`
        : `<span>La première personne qui la tire gagne <b>${prize}</b> · fin dans ${d} j ${hr} h</span>`}
      ${h.previous ? `<small class="hunt-prev">Semaine dernière : ${esc(h.previous.card.name)} · ${h.previous.winner ? `trouvée par ${esc(h.previous.winner.name)}` : 'personne ne l\'a eue'}</small>` : ''}
    </div>
    ${h.winner ? '' : `<button class="btn btn-holo" data-action="go-booster" data-set="${esc(c.setId)}">🎴 Chasser</button>`}
  </div>`;
}

// ---------- Booster Mystère (toutes les extensions) ----------
const setById = id => (id === state.mystery?.id ? state.mystery : state.sets.find(s => s.id === id));
function renderMystery() {
  const el = $('#mystery'), m = state.mystery;
  if (!el || !m) return;
  el.innerHTML = `<div class="mystery-box">
    <div class="mystery-ico">❓</div>
    <div class="mystery-text"><small>BOOSTER MYSTÈRE · TOUTES LES EXTENSIONS</small><b>Pas d'idée ? Laisse le hasard choisir</b>
      <span>${m.pack.size} cartes piochées dans les ${m.sets} extensions (${fmt(m.total)} cartes), la rare en dernier</span></div>
    <div class="buy">
      ${buyButton(m)}
      ${buy10Button(m)}
      ${state.me.goldPacks > 0 ? `<button class="btn btn-gold btn-goldpack" data-action="open-gold" data-set="${esc(m.id)}" title="Ouvrir un booster doré">✨</button>` : ''}
      <button class="btn btn-rates" data-action="rates" data-set="${esc(m.id)}" title="Taux du booster Mystère">%</button>
    </div>
  </div>`;
  refreshBuyButtons();
}

// ---------- Boosters dorés ----------
function renderGold() {
  const el = $('#gold');
  if (!el) return;
  const n = state.me.goldPacks || 0;
  el.innerHTML = n ? `<div class="gold-box">✨ <span>Tu as <b>${n} booster${n > 1 ? 's' : ''} doré${n > 1 ? 's' : ''}</b> : dernière carte Ultra rare ou mieux garantie.
    Touche <b>✨</b> sur l'extension de ton choix.</span></div>` : '';
}

// Bouton x10 : utilise d'abord les boosters gratuits, le reste est payé
function buy10Button(s) {
  const pk = Math.min(pocketFor(s), 10);
  const free = Math.min(state.me.freePacks || 0, 10 - pk) + pk;
  const toPay = (10 - free) * s.pack.price;
  return `<button class="btn btn-x10 ${toPay === 0 ? 'btn-gold' : ''}" data-action="open10" data-set="${esc(s.id)}" data-price="${toPay}"
    title="Ouvrir 10 boosters${free ? ` (dont ${free} gratuit${free > 1 ? 's' : ''})` : ''}">x10<small>${toPay === 0 ? (pk ? '🎉' : '🎁') : `${coinIcon('pokepieces')}${fmt(toPay)}`}</small></button>`;
}

// ---------- Boosters Pocket offerts ----------
function renderPocket() {
  const el = $('#pocket');
  if (!el) return;
  const n = state.me.pocketPacks || 0;
  const sets = Object.entries(state.me.setPacks || {}).filter(([id, k]) => k > 0 && state.sets?.some(s => s.id === id));
  el.innerHTML = (n ? `<div class="gold-box pocket-box">🎉 <span>Tu as <b>${n} booster${n > 1 ? 's' : ''} Pocket offert${n > 1 ? 's' : ''}</b>, à ouvrir sur les extensions TCG Pocket.</span>
    <button class="btn btn-gold" data-action="pocket-shop">Voir</button></div>` : '')
    + sets.map(([id, k]) => `<div class="gold-box pocket-box">🎉 <span>Tu as <b>${k} booster${k > 1 ? 's' : ''} ${esc(state.sets.find(s => s.id === id).name)} offert${k > 1 ? 's' : ''}</b>.</span>
    <button class="btn btn-gold" data-action="set-shop" data-set="${esc(id)}">Voir</button></div>`).join('');
}

// Pop-up du cadeau d'arrivée de TCG Pocket : affiché une seule fois (le cadeau est noté dès qu'on le récupère)
function showPocketGift() {
  const n = state.me.pocketGift;
  if (!n || document.getElementById('pocket-gift')) return;
  const d = document.createElement('div');
  d.id = 'pocket-gift';
  d.className = 'gift-overlay';
  d.innerHTML = `<div class="gift-card" role="dialog" aria-modal="true" aria-labelledby="gift-title">
    <div class="gift-emoji">🎉</div>
    <h2 id="gift-title">TCG Pocket arrive sur HoloClub !</h2>
    <p>Pour fêter ça, tu reçois <b>${n} boosters offerts</b> à ouvrir sur les extensions <b>TCG Pocket</b>
      (Puissance Génétique, L'Île Fabuleuse, Méga-Ascension…).</p>
    <button class="btn btn-gold gift-btn" data-action="pocket-gift">Récupérer mes ${n} boosters</button>
  </div>`;
  document.body.append(d);
  setTimeout(confetti, 300);
}
async function claimPocketGift(btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/pocket-gift', {});
    state.me.pocketPacks = r.pocketPacks;
  } catch (e) { toast(e.message, true); }
  delete state.me.pocketGift;
  document.getElementById('pocket-gift')?.remove();
  goPocketShop();
  if (state.me.setGift) setTimeout(showSetGift, 800);
}
// Pop-up d'un airdrop sur une extension : affiché tant qu'il n'est pas récupéré
function showSetGift() {
  const g = state.me.setGift;
  if (!g || document.getElementById('pocket-gift') || document.getElementById('set-gift')) return;
  const d = document.createElement('div');
  d.id = 'set-gift';
  d.className = 'gift-overlay';
  d.innerHTML = `<div class="gift-card" role="dialog" aria-modal="true" aria-labelledby="set-gift-title">
    <div class="gift-emoji">🎁</div>
    <h2 id="set-gift-title">${g.n} boosters ${esc(g.setName)} offerts&nbsp;!</h2>
    <p>${esc(g.text)}</p>
    <button class="btn btn-gold gift-btn" data-action="set-gift">Récupérer mes ${g.n} boosters</button>
  </div>`;
  document.body.append(d);
  setTimeout(confetti, 300);
}
async function claimSetGift(btn) {
  btn.disabled = true;
  const g = state.me.setGift;
  try {
    const r = await api('/api/set-gift', { key: g.key });
    state.me.setPacks = r.setPacks;
    state.me.setGift = r.setGift;
  } catch (e) { toast(e.message, true); state.me.setGift = null; }
  document.getElementById('set-gift')?.remove();
  goSetShop(g.setId);
  if (state.me.setGift) setTimeout(showSetGift, 800);
}
function goSetShop(id) {
  const s = state.sets?.find(x => x.id === id);
  state.shopSearch = '';
  if (s) state.shopSerie = s.serie;
  const flash = () => {
    const art = document.getElementById(`set-${id}`);
    if (art) { art.scrollIntoView({ behavior: 'smooth', block: 'center' }); art.classList.add('set-flash'); setTimeout(() => art.classList.remove('set-flash'), 2600); }
  };
  if (location.hash !== '#/boutique') { state.goSet = id; location.hash = '#/boutique'; }
  else { renderSeries(); renderSets(); renderPocket(); setTimeout(flash, 100); }
}
function goPocketShop() {
  state.shopSerie = 'tcgp'; state.shopSearch = '';
  if (location.hash !== '#/boutique') location.hash = '#/boutique';
  else { renderSeries(); renderSets(); renderPocket(); }
  setTimeout(() => $('#series')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
}

// ---------- Boosters gratuits (1 toutes les 10 min, 20 max) ----------
let freeDeadline = 0; // instant où le prochain booster gratuit arrive (horloge du navigateur)
function syncFree(d) {
  if (d.freePacks === undefined) return;
  const before = state.me.freePacks;
  state.me.freePacks = d.freePacks;
  state.me.freeMax = d.freeMax || state.me.freeMax || 20;
  freeDeadline = d.nextFreeIn == null ? 0 : Date.now() + d.nextFreeIn;
  renderFree();
  if (before !== d.freePacks) { renderSets(); renderMystery(); }
}
function renderFree() {
  const el = $('#free');
  if (!el || !state.me) return;
  const n = state.me.freePacks || 0, max = state.me.freeMax || 20;
  const left = freeDeadline ? Math.max(0, freeDeadline - Date.now()) : 0;
  const mm = String(Math.floor(left / 60000)).padStart(2, '0'), ss = String(Math.floor(left / 1000) % 60).padStart(2, '0');
  el.innerHTML = `<div class="free-box">
    <div class="free-ico">🎁</div>
    <div class="daily-text"><b>Boosters gratuits : ${n} / ${max}</b>
      <span>${n >= max ? 'Stock plein, ouvre-les !' : `+1 dans ${mm}:${ss}`} · 1 toutes les 10 min</span>
      ${state.me.pityMax ? `<span class="pity">🎯 Hyper rare garantie dans <b>${fmt(state.me.pityMax - (state.me.pity || 0))}</b> booster${state.me.pityMax - (state.me.pity || 0) > 1 ? 's' : ''}</span>` : ''}</div>
    <div class="free-bar"><i style="width:${(n / max * 100).toFixed(1)}%"></i></div>
  </div>`;
}
// Le minuteur avance tout seul ; à zéro, on ajoute le booster sans attendre le serveur
setInterval(() => {
  if (!state.me || !freeDeadline) return;
  if (Date.now() >= freeDeadline) {
    const was = state.me.freePacks;
    state.me.freePacks = Math.min((state.me.freeMax || 20), was + 1);
    freeDeadline = state.me.freePacks >= (state.me.freeMax || 20) ? 0 : freeDeadline + 10 * 60 * 1000;
    if (state.me.freePacks !== was && !document.querySelector('#shop-search:focus')) { renderSets(); renderMystery(); }
  }
  renderFree();
}, 1000);

// Séries (Méga-Évolution, Écarlate et Violet…), de la plus récente à la plus ancienne
function seriesList() {
  const seen = new Map();
  for (const s of state.sets) if (!seen.has(s.serie)) seen.set(s.serie, s.serieName || s.serie);
  return [...seen];
}

function renderSeries() {
  const el = $('#series');
  if (!el) return;
  if (state.shopSearch.trim()) { el.innerHTML = ''; return; }
  const favs = state.favs?.size ? [['fav', `⭐ Favoris ${state.favs.size}`]] : [];
  el.innerHTML = [...favs, ...seriesList()].map(([id, name]) =>
    `<button class="chip ${id === state.shopSerie ? 'active' : ''}" data-action="serie" data-serie="${esc(id)}">${esc(name)}</button>`).join('');
}

function renderSets() {
  const el = $('#sets');
  if (!el) return;
  const q = state.shopSearch.trim().toLowerCase();
  const shown = q
    ? state.sets.filter(s => `${s.name} ${s.serieName}`.toLowerCase().includes(q))
    : state.shopSerie === 'fav' ? state.sets.filter(s => state.favs.has(s.id))
    : state.sets.filter(s => s.serie === state.shopSerie);
  el.innerHTML = shown.map(s => `
    <article class="set" id="set-${esc(s.id)}">
      <button class="fav-btn ${state.favs?.has(s.id) ? 'on' : ''}" data-action="fav-set" data-set="${esc(s.id)}"
        title="${state.favs?.has(s.id) ? 'Retirer des favoris' : 'Mettre en favori'}" aria-label="Favori">${state.favs?.has(s.id) ? '★' : '☆'}</button>
      <div class="set-art">
        ${s.cover ? `<img class="cover" src="${esc(s.cover)}/low.webp" alt="" loading="lazy">` : ''}
        ${s.logo ? `<img class="set-logo" src="${esc(s.logo)}" alt="${esc(s.name)}" loading="lazy">` : `<div class="set-name-big">${esc(s.name)}</div>`}
      </div>
      <div class="set-body">
        <div class="set-title">${esc(s.name)}<small>${s.owned} / ${s.total}</small></div>
        <div class="progress"><i style="width:${(s.owned / s.total * 100).toFixed(1)}%"></i></div>
        <div class="set-meta">${esc(s.pack.label)}${s.releaseDate ? ` · ${esc(s.releaseDate.slice(0, 4))}` : ''}</div>
        <div class="buy">
          ${buyButton(s)}
          ${buy10Button(s)}
          ${state.me.goldPacks > 0 ? `<button class="btn btn-gold btn-goldpack" data-action="open-gold" data-set="${esc(s.id)}" title="Ouvrir un booster doré">✨</button>` : ''}
          <button class="btn btn-rates" data-action="rates" data-set="${esc(s.id)}" title="Taux de cette extension">%</button>
          <button class="btn btn-cards" data-action="see-cards" data-set="${esc(s.id)}">🔍 Voir les ${fmt(s.total)} cartes</button>
        </div>
      </div>
    </article>`).join('') || '<p class="empty">Aucune extension trouvée.</p>';
  refreshBuyButtons();
}

// Taux d'une extension (fenêtre)
function showRates(setId) {
  const s = setById(setId);
  if (!s) return;
  zoom.hidden = false;
  zoom.innerHTML = `<div class="rates-box">
    <h3>${esc(s.name)}</h3>
    <p class="small">Booster : ${esc(s.pack.label)}. Les cartes sortent dans l'ordre, le hit en dernier.</p>
    <table class="rates">
      <thead><tr><th>Rareté</th><th>Cartes</th><th>Au moins une</th></tr></thead>
      <tbody>${s.rates.map(r => `<tr><td><span class="cls cls-${r.cls}">${esc(r.label)}</span></td><td>${r.count}</td><td>${fmtOdds(r.chance)}</td></tr>`).join('')}</tbody>
    </table>
    <button class="btn" data-action="close-zoom">Fermer</button>
  </div>`;
}

function renderDaily() {
  const el = $('#daily');
  if (!el) return;
  const ready = state.me.nextDailyPoke <= 0;
  const h = Math.ceil(state.me.nextDailyPoke / 3_600_000);
  el.innerHTML = `
    <div class="daily">
      <div class="daily-ico">🎁</div>
      <div class="daily-text"><b>Récompense du jour</b><span>${ready ? `${fmt(state.dailyPoke)} Poképièces t'attendent` : `Reviens dans ${h} h`}</span></div>
      <button class="btn btn-gold" data-action="daily" ${ready ? '' : 'disabled'}>${ready ? 'Récupérer' : 'Pris'}</button>
    </div>`;
}

// Conversion à sens unique : CasinoCoins -> Poképièces
function renderConvert() {
  const el = $('#convert');
  if (!el) return;
  const { rate, min } = state.convert;
  el.innerHTML = `
    <form class="convert" data-form="convert">
      <div class="convert-head">
        <b>Convertir mes CasinoCoins</b>
        <span>${rate} ${coinIcon('coins', true)} = 1 ${coinIcon('pokepieces', true)} · sens unique</span>
      </div>
      <p class="convert-limit" id="convert-limit"></p>
      <div class="convert-row">
        <label class="convert-input">${coinIcon('coins')}
          <input id="convert-amount" type="number" inputmode="numeric" min="${min}" step="${rate}" placeholder="${min}" aria-label="CasinoCoins à convertir">
        </label>
        <button type="button" class="chip" data-action="convert-max">Max</button>
        <span class="convert-arrow">→</span>
        <span class="convert-out">${coinIcon('pokepieces')}<b id="convert-out">0</b></span>
        <button class="btn btn-holo" id="convert-go" disabled>Convertir</button>
      </div>
    </form>
    <div class="casino-hint">🎰 <span>Des CasinoCoins en plus ? Joue au casino sur Discord : <code>/slots</code> <code>/blackjack</code> <code>/roulette</code> <code>/daily</code></span></div>`;
  $('#convert-amount').addEventListener('input', refreshConvert);
  refreshConvert();
}

function refreshConvert() {
  const input = $('#convert-amount');
  if (!input || !state.me) return;
  const n = Math.floor(Number(input.value) || 0);
  const out = Math.floor(n / state.convert.rate);
  $('#convert-out').textContent = fmt(out);
  // Plafond : state.convert.max CasinoCoins convertis au plus sur 24 h glissantes
  const max = state.convert.max, left = state.me.convertLeft ?? max;
  const lim = $('#convert-limit');
  if (lim && max) {
    lim.innerHTML = left > 0
      ? `Limite : ${fmt(max)} ${coinIcon('coins', true)} par 24 h · encore <b>${fmt(left)}</b> convertibles`
      : `Limite de ${fmt(max)} ${coinIcon('coins', true)} par 24 h atteinte, reviens plus tard`;
    lim.classList.toggle('over', n > left || left <= 0);
  }
  $('#convert-go').disabled = state.me.coins == null || n < state.convert.min || n > state.me.coins || out < 1 || (max && n > left);
}

function refreshBuyButtons() {
  document.querySelectorAll('[data-action="open"]:not([data-free]), [data-action="open10"]').forEach(b => { b.disabled = Number(b.dataset.price) > state.me.pokepieces; });
}

// ---------- Classeur ----------
// ---------- Classeur : vue « Extensions » (progression de chaque extension) ----------
const CLS_SHORT = { C: 'C', U: 'U', R: 'R', RH: 'Holo', H1: 'DR', PIKA: 'Pika', UR: 'UR', IR: 'IR', SH: 'Shiny', SIR: 'SIR', HR: 'HR', RGB: 'RGB' };
const CLS_NAME = { C: 'Commune', U: 'Peu commune', R: 'Rare', RH: 'Rare holo', H1: 'Double rare / V', PIKA: 'Pikachu Rare', UR: 'Ultra rare',
  IR: 'Illustration rare', SH: 'Chromatique', SIR: 'Illustration spéciale rare', HR: 'Hyper rare', RGB: 'RGB Rare' };

async function viewExtensions() {
  const v = $('#view');
  state.ext ||= { show: 'all', sort: 'cards', q: '' };
  v.innerHTML = `${collBanner()}<h1>${state.collUser ? `Classeur de ${esc(state.collUser.name)}` : 'Classeur'}</h1>
    <button class="all-cards" data-action="binder-open" data-set="all">📚 <b>Toutes les cartes</b><span id="all-count"></span><i>→</i></button>
    <div id="set-rewards"></div>
    <div class="ext-bar">
      <span id="ext-count" class="ext-count"></span>
      <input id="ext-search" class="ext-search" type="search" placeholder="Chercher une extension…" value="${esc(state.ext.q)}">
      <div class="seg"><span>Afficher</span>${[['all', 'Tous'], ['todo', 'À compléter'], ['done', 'Complets']]
        .map(([k, l]) => `<button class="${state.ext.show === k ? 'on' : ''}" data-action="ext-show" data-k="${k}">${l}</button>`).join('')}</div>
      <div class="seg"><span>Trier</span>${[['cards', 'Plus de cartes'], ['pct', 'Plus avancés'], ['az', 'A → Z']]
        .map(([k, l]) => `<button class="${state.ext.sort === k ? 'on' : ''}" data-action="ext-sort" data-k="${k}">${l}</button>`).join('')}</div>
    </div>
    <div id="ext-grid" class="ext-grid"><p class="empty">Chargement…</p></div>`;
  $('#ext-search').addEventListener('input', e => { state.ext.q = e.target.value; drawExtensions(); });
  state.summary = await api(`/api/collection/summary${state.collUser ? `?user=${state.collUser.id}` : ''}`);
  drawSetRewards();
  drawExtensions();
}

// Paliers des extensions (50 %, 75 %, 100 %) : récompenses à récupérer
const MILESTONE_ICON = { 50: '🥉', 75: '🥈', 100: '🥇' };
function drawSetRewards() {
  const el = $('#set-rewards');
  if (!el || state.collUser) return;
  const ready = state.summary.flatMap(s => (s.milestones || []).filter(m => m.ready).map(m => ({ ...m, s })));
  const sum = ready.reduce((t, m) => ({ pp: t.pp + (m.reward.pp || 0), free: t.free + (m.reward.free || 0), gold: t.gold + (m.reward.gold || 0) }), { pp: 0, free: 0, gold: 0 });
  el.innerHTML = ready.length ? `<section class="set-rewards">
    <div class="sr-head"><b>🎁 ${ready.length} récompense${ready.length > 1 ? 's' : ''} d'extension à récupérer</b>
      ${ready.length > 1 ? `<button class="btn btn-gold" data-action="set-reward" data-all="1">Tout récupérer · ${rewardText(sum)}</button>` : ''}</div>
    ${ready.slice(0, 8).map(m => `<div class="sr-row"><span>${MILESTONE_ICON[m.pct]} <b>${esc(m.s.name)}</b> · ${m.pct} % (${m.need} cartes)</span>
      <button class="btn btn-gold" data-action="set-reward" data-set="${esc(m.s.id)}" data-pct="${m.pct}">${rewardText(m.reward)}</button></div>`).join('')}
    ${ready.length > 8 ? `<small class="muted">… et ${ready.length - 8} autres</small>` : ''}
  </section>` : `<p class="small muted sr-hint">🥉 50 % · 🥈 75 % · 🥇 100 % d'une extension : chaque palier rapporte des Poképièces (plus l'extension est grande, plus c'est gros), 🎁 à 75 % et ✨ à 100 %.</p>`;
}

function drawExtensions() {
  const el = $('#ext-grid');
  if (!el || !state.summary) return;
  const { show, sort } = state.ext, q = norm(state.ext.q).trim();
  const all = state.summary;
  const own = all.reduce((n, s) => n + s.owned, 0), tot = all.reduce((n, s) => n + s.total, 0);
  $('#all-count').textContent = `${fmt(own)} / ${fmt(tot)} · ${(own / tot * 100).toFixed(1).replace('.', ',')} %`;
  let list = all.filter(s => (show === 'all' || (show === 'todo' ? s.owned > 0 && s.owned < s.total : s.owned === s.total))
    && (!q || norm(`${s.name} ${s.serieName}`).includes(q)));
  const byDate = (a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || '');
  list.sort(sort === 'az' ? (a, b) => a.name.localeCompare(b.name, 'fr')
    : sort === 'pct' ? (a, b) => (b.owned / b.total - a.owned / a.total) || byDate(a, b)
    : (a, b) => (b.owned - a.owned) || byDate(a, b));
  $('#ext-count').textContent = `${list.length} extension${list.length > 1 ? 's' : ''}`;
  el.innerHTML = list.map(s => {
    const pct = Math.floor(s.owned / s.total * 100);
    return `<button class="ext-card${s.owned === s.total ? ' done' : ''}" data-action="binder-open" data-set="${esc(s.id)}">
      <div class="ext-cover">${s.cover ? `<img src="${esc(s.cover)}/low.webp" alt="" loading="lazy">` : ''}</div>
      <div class="ext-body">
        <b class="ext-name">${esc(s.name)}</b>
        <span class="ext-num">${s.owned}/${s.total} · ${pct} %${s.owned === s.total ? ' · ✅' : ''}</span>
        <div class="ext-bar-p"><i style="width:${(s.owned / s.total * 100).toFixed(1)}%"></i></div>
        <div class="ext-cls">${s.byClass.map(([k, o, t]) => `<span class="cls-${k}${o === t ? ' full' : ''}" title="${esc(CLS_NAME[k] || k)}">${CLS_SHORT[k] || k} ${o}/${t}</span>`).join('')}</div>
        ${s.milestones ? `<div class="ext-steps">${s.milestones.map(m => `<span class="${m.claimed ? 'got' : m.ready ? 'ready' : ''}" title="${m.pct} % : ${m.need} cartes · ${esc(rewardText(m.reward))}${m.claimed ? ' · récupéré' : ''}">${MILESTONE_ICON[m.pct]} ${m.pct} %</span>`).join('')}</div>` : ''}
      </div>
    </button>`;
  }).join('') || '<p class="empty">Aucune extension ici.</p>';
}

async function viewBinder() {
  if (!state.binderSet) return viewExtensions();
  const v = $('#view');
  if (!state.sets.length) Object.assign(state, await api('/api/sets'));
  const all = state.binderSet === 'all';
  v.innerHTML = `${collBanner()}<h1>${state.collUser ? `Classeur de ${esc(state.collUser.name)}` : 'Classeur'}</h1>
    <button class="chip back-chip" data-action="binder-open" data-set="">← Toutes les extensions</button>
    <label class="binder-pick">Extension
      <select id="binder-set">
        <option value="all" ${all ? 'selected' : ''}>📚 Toutes les extensions (${fmt(state.sets.reduce((n, s) => n + s.owned, 0))} / ${fmt(state.sets.reduce((n, s) => n + s.total, 0))})</option>
        ${seriesList().map(([id, name]) => `<optgroup label="${esc(name)}">${state.sets.filter(s => s.serie === id)
        .map(s => `<option value="${esc(s.id)}" ${s.id === state.binderSet ? 'selected' : ''}>${esc(s.name)} (${s.owned}/${s.total})</option>`).join('')}</optgroup>`).join('')}
      </select>
    </label>
    <input id="binder-search" class="binder-search" type="search" placeholder="Chercher une carte (Dracaufeu, Pikachu…)" value="${esc(state.binderSearch || '')}" aria-label="Chercher une carte">
    <div id="binder"><p class="empty">Chargement${all ? ' des ' + fmt(state.sets.reduce((n, s) => n + s.total, 0)) + ' cartes' : ''}…</p></div>`;
  $('#binder-set').addEventListener('change', e => { state.binderSet = e.target.value; viewBinder(); });
  $('#binder-search').addEventListener('input', e => { state.binderSearch = e.target.value; drawBinder(); });
  const data = await api(`/api/collection?set=${encodeURIComponent(state.binderSet)}${state.collUser ? `&user=${state.collUser.id}` : ''}`);
  state.binderCards = data.all ? expandAll(data) : data.cards;
  state.binderAll = !!data.all;
  drawBinder();
}

// Toutes les extensions : le serveur envoie une ligne compacte par carte, on reconstruit les cartes ici
function expandAll(d) {
  const f = Object.fromEntries(d.fields.map((k, i) => [k, i]));
  return d.cards.map(r => {
    const set = d.sets[r[f.set]], cls = r[f.cls];
    return {
      id: r[f.id], name: r[f.name], image: r[f.image], number: r[f.number], tier: r[f.tier], rarity: r[f.rarity], cls,
      odds: r[f.odds], qty: r[f.qty], lang: r[f.lang] || undefined, locked: !!r[f.locked], setId: set.id, setName: set.name,
      classLabel: d.classes.label[cls], classOdds: set.rates[cls] || 0, sell: r[f.sell], price: r[f.price] || 0,
    };
  });
}

const norm = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
let binderMore = null; // charge la suite du classeur quand on approche du bas
window.addEventListener('scroll', () => binderMore?.(), { passive: true });
window.addEventListener('resize', () => binderMore?.(), { passive: true });

function drawBinder() {
  const cards = state.binderCards;
  if (!cards) return;
  const owned = cards.filter(c => c.qty > 0).length;
  const doubles = cards.reduce((s, c) => s + Math.max(0, c.qty - 1), 0);
  const sellable = cards.filter(c => !c.locked);
  const gain = sellable.reduce((s, c) => s + Math.max(0, c.qty - 1) * c.sell, 0);
  const nLocked = cards.filter(c => c.locked && c.qty > 0).length;
  const worth = cards.reduce((s, c) => s + c.qty * (c.price || 0), 0); // valeur Cardmarket de ce que je possède
  const q = norm(state.binderSearch).trim();
  const sort = state.binderSort || 'num', cls = state.binderCls || '';
  const classes = CLASS_RANK.filter(k => cards.some(c => c.cls === k));
  const shown = cards.filter(c => ({ all: true, owned: c.qty > 0, missing: c.qty === 0, doubles: c.qty > 1, locked: c.locked && c.qty > 0 }[state.filter])
    && (!cls || c.cls === cls) && (!q || norm(c.name).includes(q)));
  if (sort === 'rare') shown.sort((a, b) => (rankOf(a) - rankOf(b)) || (a.odds - b.odds));
  else if (sort === 'az') shown.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  else if (sort === 'price') shown.sort((a, b) => (b.price || 0) - (a.price || 0));
  const grouped = state.binderAll && sort === 'num'; // titres d'extension seulement dans l'ordre des numéros
  $('#binder').innerHTML = `
    <div class="binder-head">
      <div class="binder-stats"><b>${fmt(owned)}</b> / ${fmt(cards.length)} cartes · ${fmt(doubles)} double${doubles > 1 ? 's' : ''}${worth ? ` · valeur <b class="worth">${euro(worth)}</b>` : ''}</div>
      ${state.collUser ? '' : `<button class="btn" data-action="sell" ${gain ? '' : 'disabled'} title="Choisis les raretés à recycler ; les cartes verrouillées 🔒 ne bougent pas">♻️ Recycler les doublons</button>`}
    </div>
    <div class="filters chips">${[['all', 'Toutes'], ['owned', 'Possédées'], ['missing', 'Manquantes'], ['doubles', 'Doubles'], ...(nLocked ? [['locked', `🔒 Verrouillées ${nLocked}`]] : [])]
      .map(([k, l]) => `<button class="chip ${state.filter === k ? 'active' : ''}" data-action="filter" data-filter="${k}">${l}</button>`).join('')}</div>
    <div class="binder-tools">
      <div class="seg"><span>Trier</span>${[['num', 'Numéro'], ['rare', 'Rareté'], ['price', 'Prix'], ['az', 'A → Z']]
        .map(([k, l]) => `<button class="${sort === k ? 'on' : ''}" data-action="binder-sort" data-k="${k}">${l}</button>`).join('')}</div>
      <label class="cls-pick">Rareté <select id="binder-cls">
        <option value="">Toutes</option>${classes.map(k => `<option value="${k}" ${cls === k ? 'selected' : ''}>${esc(CLS_NAME[k] || k)}</option>`).join('')}
      </select></label>
    </div>
    ${q || cls || state.filter !== 'all' ? `<p class="small binder-count">${fmt(shown.length)} carte${shown.length > 1 ? 's' : ''} trouvée${shown.length > 1 ? 's' : ''}</p>` : ''}
    <div class="grid" id="binder-grid"></div>
    <div id="binder-more"></div>`;
  // Affichage progressif : 120 cartes à la fois, la suite arrive quand on descend
  const grid = $('#binder-grid');
  let i = 0, lastSet = null;
  const CHUNK = 120;
  const more = () => {
    const html = [];
    for (const end = Math.min(i + CHUNK, shown.length); i < end; i++) {
      const c = shown[i];
      if (grouped && c.setId !== lastSet) { lastSet = c.setId; html.push(`<h3 class="grid-set">${esc(c.setName)}</h3>`); }
      html.push(`<button data-action="zoom" data-id="${esc(c.id)}">${cardHTML(c, { qty: c.qty, low: true, dim: c.qty === 0, locked: c.locked && c.qty > 0, price: true })}</button>`);
    }
    grid.insertAdjacentHTML('beforeend', html.join(''));
  };
  $('#binder-cls').addEventListener('change', e => { state.binderCls = e.target.value; drawBinder(); });
  if (!shown.length) grid.innerHTML = '<p class="empty">Rien ici.</p>';
  more();
  const sentinel = $('#binder-more');
  binderMore = () => {
    if (!sentinel.isConnected) { binderMore = null; return; }
    while (i < shown.length && sentinel.getBoundingClientRect().top < innerHeight + 1200) more();
  };
  binderMore();
}

// ---------- Admin (onglet visible seulement pour les comptes admin) ----------
const ago = t => {
  if (!t) return '—';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'à l\'instant';
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  return new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

async function viewAdmin() {
  const v = $('#view');
  state.admin ||= { user: null, search: '' };
  v.innerHTML = `<h1>Admin</h1><p class="sub">Joueurs, dons et journal des ouvertures.</p>
    <h2>👥 Joueurs</h2>
    <input id="admin-search" class="binder-search" type="search" placeholder="Chercher un joueur…" value="${esc(state.admin.search)}">
    <div id="admin-users" class="admin-users"><p class="empty">Chargement…</p></div>
    <h2 id="opens-title">📦 Ouvertures de boosters</h2>
    <div id="admin-opens-filter"></div>
    <div id="admin-opens" class="admin-opens"></div>
    <div id="admin-opens-more"></div>
    <h2>🎉 Événements</h2>
    <div id="admin-events"></div>
    <h2>📝 Dons des admins</h2>
    <div id="admin-log" class="admin-log"></div>`;
  $('#admin-search').addEventListener('input', e => { state.admin.search = e.target.value; drawAdminUsers(); });
  await Promise.all([loadAdminUsers(), loadOpens(true), loadAdminLog(), loadAdminEvents()]);
}

async function loadAdminEvents() {
  const el = $('#admin-events');
  if (!el) return;
  const [{ kinds, events }] = await Promise.all([api('/api/admin/events'), state.sets.length ? null : api('/api/sets').then(d => Object.assign(state, d))]);
  const now = Date.now();
  el.innerHTML = `<form class="ev-form" data-form="event">
      <label>Type<select name="kind">${Object.entries(kinds).map(([k, x]) => `<option value="${k}">${x.emoji} ${esc(x.label)} · ${esc(x.desc)}</option>`).join('')}</select></label>
      <label>Extension<select name="set"><option value="">Toutes les extensions</option><option value="random">🎲 Une extension au hasard</option>
        ${seriesList().map(([id, name]) => `<optgroup label="${esc(name)}">${state.sets.filter(x => x.serie === id).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</optgroup>`).join('')}</select></label>
      <label>Durée<select name="hours">${[[2, '2 h'], [6, '6 h'], [24, '24 h'], [48, '48 h (week-end)'], [72, '3 jours'], [168, '1 semaine']].map(([h, l]) => `<option value="${h}" ${h === 48 ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="ev-ann"><input type="checkbox" name="announce" checked> Annoncer sur Discord (sans mention)</label>
      <button class="btn btn-holo">Lancer maintenant</button>
    </form>
    <div class="ev-list">${events.map(e => { const on = e.startsAt <= now && e.endsAt > now; return `<div class="log-row"><span>${on ? '🟢 en cours' : ago(e.endsAt)}</span>
      <span>${e.emoji} <b>${esc(e.label)}</b> · ${e.setName ? esc(e.setName) : 'toutes les extensions'} · ${on ? `fin dans ${dur(e.endsAt - now)}` : 'terminé'}
      ${on ? `<button class="chip" data-action="event-end" data-id="${e.id}">Arrêter</button>` : ''}</span></div>`; }).join('') || '<p class="empty">Aucun événement pour l\'instant.</p>'}</div>`;
}

async function loadAdminUsers() {
  state.admin.users = await api('/api/admin/users');
  drawAdminUsers();
}

function drawAdminUsers() {
  const el = $('#admin-users');
  if (!el) return;
  const q = norm(state.admin.search).trim();
  const users = state.admin.users.filter(u => !q || norm(u.name).includes(q)).sort((a, b) => (b.lastOpen || b.createdAt) - (a.lastOpen || a.createdAt));
  el.innerHTML = users.map(u => `
    <article class="admin-user" data-user="${u.id}">
      <div class="au-top">
        ${avatarHTML(u)}
        <div class="au-name"><b><a class="plink" href="#/profil/${u.id}">${esc(u.name)}</a></b>${u.isAdmin ? ' <span class="cls cls-UR">admin</span>' : ''}${u.badge ? ` ${badgeHTML(u.badge, u.badgeColor, true)}` : ''}
          <small>inscrit ${ago(u.createdAt)} · dernier booster ${ago(u.lastOpen)}</small></div>
      </div>
      <div class="au-stats">
        <span>${coinIcon('pokepieces', true)} <b>${fmt(u.pokepieces)}</b></span>
        <span>🎁 <b>${u.freePacks}</b></span>
        <span>📦 <b>${fmt(u.packsOpened)}</b> boosters</span>
        <span>🃏 <b>${fmt(u.distinctCards)}</b> cartes (${fmt(u.totalCards)})</span>
      </div>
      <form class="au-give" data-form="give" data-user="${u.id}">
        <label>Poképièces<input name="pp" type="number" inputmode="numeric" step="1" placeholder="ex. 1000"></label>
        <label>Boosters 🎁<input name="free" type="number" inputmode="numeric" step="1" placeholder="ex. 10"></label>
        <label class="au-reason">Motif<input name="reason" maxlength="80" placeholder="facultatif"></label>
        <div class="au-actions">
          <button class="btn btn-holo">Donner</button>
          <button type="button" class="chip" data-action="admin-quick" data-user="${u.id}" data-free="10">+10 🎁</button>
          <button type="button" class="chip" data-action="admin-quick" data-user="${u.id}" data-pp="1000">+1 000 P</button>
          <button type="button" class="chip" data-action="admin-filter" data-user="${u.id}">Ses ouvertures</button>
        </div>
      </form>
      <details class="au-badge" ${u.badge ? 'open' : ''}><summary>🏷️ Étiquette sur le profil${u.badge ? ` : <b>${esc(u.badge)}</b>` : ''}</summary>
        <form data-form="badge" data-user="${u.id}">
          <label>Étiquette<input name="badge" maxlength="20" placeholder="ex. TRICHEUR" value="${esc(u.badge)}"></label>
          <label class="au-reason">Explication (visible sur le profil)<input name="note" maxlength="200" placeholder="facultatif" value="${esc(u.badgeNote)}"></label>
          <div class="au-colors"><span>Couleur</span>
            ${BADGE_COLORS.map(c => `<button type="button" class="swatch${(u.badgeColor || '#e0213a') === c ? ' on' : ''}" style="--sw:${c}" data-action="badge-swatch" data-color="${c}" aria-label="${c}"></button>`).join('')}
            <label class="swatch-custom" title="Autre couleur"><input type="color" name="color" value="${esc(u.badgeColor || '#e0213a')}">🎨</label>
            <span class="badge-preview">${badgeHTML(u.badge || 'APERÇU', u.badgeColor || '#e0213a', true)}</span>
          </div>
          <div class="au-actions">
            <button class="btn btn-holo">Enregistrer</button>
            <button type="button" class="chip" data-action="admin-badge-quick" data-user="${u.id}" data-badge="TRICHEUR">TRICHEUR</button>
            ${u.badge ? `<button type="button" class="chip" data-action="admin-badge-quick" data-user="${u.id}" data-badge="">✕ Retirer</button>` : ''}
          </div>
        </form>
      </details>
      ${u.bio ? `<p class="au-bio small">Bio : « ${esc(u.bio)} » <button type="button" class="chip" data-action="admin-clear-bio" data-user="${u.id}">Effacer la bio</button></p>` : ''}
    </article>`).join('') || '<p class="empty">Aucun joueur.</p>';
}

// ---------- Recyclage des doublons : une tuile par rareté, à recycler ou à garder ----------
// Par défaut on garde les gros hits (Ultra rare et au-dessus) ; le choix est retenu sur l'appareil.
const RECYCLE_KEEP_DEFAULT = ['UR', 'IR', 'SH', 'SIR', 'HR', 'RGB'];
function recycleDialog() {
  const by = new Map();
  for (const c of state.binderCards || []) {
    const n = c.locked ? 0 : Math.max(0, c.qty - 1);
    if (!n) continue;
    const g = by.get(c.cls) || { n: 0, gain: 0 };
    g.n += n; g.gain += n * c.sell; by.set(c.cls, g);
  }
  const classes = [...CLASS_RANK].reverse().filter(k => by.has(k));
  if (!classes.length) return toast('Aucun doublon à recycler');
  let keep;
  try { keep = new Set(JSON.parse(localStorage.getItem('recycleKeep')) || RECYCLE_KEEP_DEFAULT); } catch { keep = new Set(RECYCLE_KEEP_DEFAULT); }
  document.getElementById('recycle')?.remove();
  const d = document.createElement('div');
  d.id = 'recycle'; d.className = 'gift-overlay';
  const draw = () => {
    const on = classes.filter(k => !keep.has(k));
    const n = on.reduce((s, k) => s + by.get(k).n, 0), gain = on.reduce((s, k) => s + by.get(k).gain, 0);
    d.innerHTML = `<div class="recycle-card" role="dialog" aria-modal="true" aria-labelledby="rc-title">
      <div class="rc-head"><h2 id="rc-title">♻️ Recycler les doublons</h2><button class="rc-x" data-rc="close" aria-label="Fermer">✕</button></div>
      <p class="small rc-hint">Touche une rareté pour la garder ou la recycler. Tu gardes toujours 1 exemplaire, et les cartes 🔒 ne bougent pas.</p>
      <div class="rc-tiles">${classes.map(k => { const g = by.get(k), kept = keep.has(k); return `
        <button class="rc-tile t-${k} ${kept ? 'kept' : ''}" data-rc="toggle" data-k="${k}" aria-pressed="${!kept}">
          <b>${kept ? '🔒' : '♻️'} ${esc(CLS_NAME[k] || k)}</b>
          <span class="rc-num">×${fmt(g.n)} · +${fmt(g.gain)} ${coinIcon('pokepieces', true)}</span>
          <span class="rc-state">${kept ? 'Gardées' : 'Recyclées'}</span></button>`; }).join('')}</div>
      <div class="rc-actions">
        <button class="btn" data-rc="close">Annuler</button>
        <button class="btn btn-recycle" data-rc="go" ${n ? '' : 'disabled'}>Recycler ${fmt(n)} doublon${n > 1 ? 's' : ''} · +${fmt(gain)} ${coinIcon('pokepieces', true)}</button>
      </div></div>`;
    d._on = on;
  };
  const close = () => { d.remove(); document.removeEventListener('keydown', key, true); };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  d.addEventListener('click', async e => {
    if (e.target === d) return close();
    const b = e.target.closest('[data-rc]');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.rc === 'close') return close();
    if (b.dataset.rc === 'toggle') {
      const k = b.dataset.k;
      keep.has(k) ? keep.delete(k) : keep.add(k);
      localStorage.setItem('recycleKeep', JSON.stringify([...keep]));
      return draw();
    }
    if (b.dataset.rc === 'go') {
      b.disabled = true;
      try {
        const r = await api('/api/sell-doubles', { classes: d._on, ...(state.binderSet === 'all' ? {} : { setId: state.binderSet }) });
        setBalance('pokepieces', r.pokepieces);
        toast(`♻️ ${fmt(r.sold)} doublon${r.sold > 1 ? 's' : ''} recyclé${r.sold > 1 ? 's' : ''} : +${fmt(r.gained)} Poképièces`);
        close();
        viewBinder();
      } catch (err) { b.disabled = false; toast(err.message, true); }
    }
  });
  draw();
  document.addEventListener('keydown', key, true);
  document.body.append(d);
}

// ---------- Mini-jeux (gratuits, petites récompenses plafonnées par jour) ----------
const GAMES = [
  ['quiz', '🔎', 'Quelle est cette carte ?', 'Un bout d’illustration, quatre noms : trouve le bon.'],
  ['duel', '💶', 'La plus chère', 'Deux cartes : laquelle vaut le plus sur le marché (Cardmarket) ?'],
  ['memory', '🧠', 'Memory', 'Retrouve les 8 paires en le moins de coups possible.'],
  ['bourse', '📈', 'La Bourse', 'Choisis 3 de tes cartes : si leur prix monte en 3 jours, tu gagnes.'],
];
async function viewGames() {
  const v = $('#view');
  state.game ||= 'quiz';
  v.innerHTML = `<h1>Mini-jeux</h1><div id="mg-cap"></div>
    <div class="mg-pick">${GAMES.map(([k, e, t, d]) => `<button class="mg-tile ${state.game === k ? 'on' : ''}" data-action="game" data-k="${k}">
      <span class="mg-emoji">${e}</span><b>${t}</b><small>${d}</small></button>`).join('')}</div>
    <section class="mg-stage" id="mg-stage"><p class="small mg-load">Chargement…</p></section>`;
  try { state.mini = await api('/api/jeux'); } catch (err) { return toast(err.message, true); }
  drawCap();
  ({ quiz: gameQuiz, duel: gameDuel, memory: gameMemory, bourse: gameBourse })[state.game]();
}
function drawCap(r) {
  if (r) Object.assign(state.mini, { earned: r.earned, max: r.max ?? state.mini.max });
  if (r?.pokepieces != null) setBalance('pokepieces', r.pokepieces);
  const { earned, max } = state.mini, el = $('#mg-cap');
  if (!el) return;
  el.innerHTML = `<div class="mg-cap"><span>Gains du jour ${coinIcon('pokepieces', true)} <b>${fmt(earned)}</b> / ${fmt(max)}</span>
    <div class="mg-bar"><i style="width:${Math.min(100, earned / max * 100)}%"></i></div>
    ${earned >= max ? '<small>Plafond atteint : tu peux continuer pour le plaisir, les gains reviennent demain.</small>' : ''}</div>`;
}
const stage = () => $('#mg-stage');
const gainTxt = r => r.gained ? `+${fmt(r.gained)} ${coinIcon('pokepieces', true)}` : (r.earned >= r.max ? 'plafond du jour atteint' : '');

// La Bourse : 3 cartes, gain selon l'évolution de leur prix Cardmarket
const pctTxt = n => `<b class="pct ${n > 0 ? 'up' : n < 0 ? 'down' : ''}">${n > 0 ? '▲ +' : n < 0 ? '▼ ' : ''}${n.toLocaleString('fr-FR')} %</b>`;
const leftTxt = ms => {
  const h = Math.ceil(ms / 3600_000);
  return h <= 0 ? 'résultat dans quelques minutes' : h < 24 ? `résultat dans ${h} h` : `résultat dans ${Math.floor(h / 24)} j${h % 24 ? ` ${h % 24} h` : ''}`;
};
const trioHTML = t => `<div class="bo-trio">${t.cards.map(c => `<div class="bo-card">
    <div class="card">${c.image ? `<img src="${esc(c.image)}/low.webp" alt="${esc(c.name)}" draggable="false">` : ''}</div>
    <b>${esc(c.name)}</b><small>${euro(c.start)} → ${euro(c.now)}</small>${pctTxt(c.pct)}</div>`).join('')}</div>`;
async function gameBourse() {
  let d;
  try { d = await api('/api/bourse'); } catch (err) { return toast(err.message, true); }
  if (state.game !== 'bourse' || !stage()) return;
  const R = d.rules, pp = coinIcon('pokepieces', true);
  const rules = `<details class="bo-rules"><summary>Comment ça marche ?</summary><ul>
    <li>Tu choisis 3 cartes de ton classeur. Elles y restent : c'est gratuit et tu ne peux rien perdre. Un seul trio à la fois.</li>
    <li>Au bout de ${R.days} jours, on regarde la hausse moyenne de tes 3 cartes : <b>${R.perPct} ${pp} par %</b>.</li>
    <li>Les 3 cartes montent : <b>+${R.allUpBonus} ${pp}</b> de bonus. Gain maximum : ${fmt(R.max)} ${pp}.</li>
    <li>Une carte compte au plus pour +${R.cardMaxPct} % ou -${R.cardMaxPct} %.</li>
    <li>Prix Cardmarket (tendance), mis à jour chaque nuit. Cartes d'au moins ${R.minPrice} €. Ces gains ne comptent pas dans le plafond du jour.</li></ul></details>`;
  const last = d.last.length ? `<h3 class="bo-h">Mes derniers trios</h3>${d.last.map(t => `<div class="bo-last">
    <span>${t.cards.map(c => `${esc(c.name)} ${pctTxt(c.pct)}`).join(' · ')}</span><b>${t.gain ? `+${fmt(t.gain)} ${pp}` : 'Pas de gain'}</b></div>`).join('')}` : '';
  if (d.open) {
    stage().innerHTML = `<div class="bourse"><p class="duel-q">Ton trio · ${leftTxt(d.open.endsIn)}</p>${trioHTML(d.open)}
      <p class="mg-msg">Moyenne ${pctTxt(d.open.avg)} · gain pour l'instant : <b>${fmt(d.open.gain)} ${pp}</b></p>${rules}${last}</div>`;
    return;
  }
  state.trio ||= [];
  stage().innerHTML = `<div class="bourse"><p class="duel-q">Lesquelles de tes cartes vont monter ?</p>
    <div class="bo-slots" id="bo-slots"></div>
    <button class="btn btn-holo bo-go" id="bo-go"></button>
    <div class="bo-tools"><input id="bo-q" type="search" placeholder="Chercher dans mes cartes…" aria-label="Chercher dans mes cartes"></div>
    <p class="small" id="bo-count"></p><div class="bo-list" id="bo-list"></div>${rules}${last}</div>`;
  const root = stage().firstElementChild, $$ = sel => root.querySelector(sel);
  let shown = [], ask_ = 0, timer;
  const slots = () => {
    $$('#bo-slots').innerHTML = [0, 1, 2].map(i => { const c = state.trio[i]; return c
      ? `<button class="bo-slot full" data-drop="${esc(c.id)}" aria-label="Retirer ${esc(c.name)}"><img src="${esc(c.image)}/low.webp" alt=""><span>✕</span></button>`
      : `<div class="bo-slot">${i + 1}</div>`; }).join('');
    const left = 3 - state.trio.length, go = $$('#bo-go');
    go.disabled = left > 0 || !d.ready;
    go.textContent = !d.ready ? 'Les prix du jour arrivent…' : left ? `Encore ${left} carte${left > 1 ? 's' : ''} à choisir` : `Valider mon trio pour ${R.days} jours`;
    root.querySelectorAll('[data-add]').forEach(b => b.classList.toggle('on', state.trio.some(c => c.id === b.dataset.add)));
  };
  const search = async () => {
    const n = ++ask_;
    try {
      const r = await api(`/api/bourse/cartes?q=${encodeURIComponent($$('#bo-q').value)}`);
      if (n !== ask_) return; // une recherche plus récente est partie
      shown = r.cards;
      $$('#bo-count').textContent = r.total > shown.length ? `${fmt(r.total)} cartes, les ${shown.length} plus chères affichées` : r.total ? `${fmt(r.total)} carte${r.total > 1 ? 's' : ''}` : $$('#bo-q').value.trim() ? 'Aucune carte trouvée' : `Il te faut au moins 3 cartes à ${R.minPrice} € ou plus dans ton classeur : ouvre des boosters !`;
      $$('#bo-list').innerHTML = shown.map(c => `<button class="bo-pick" data-add="${esc(c.id)}">
        <div class="card"><img src="${esc(c.image)}/low.webp" alt="" loading="lazy" draggable="false"></div>
        <b>${esc(c.name)}</b><small>${esc(c.setName || '')}</small><span class="worth">${euro(c.price)}</span></button>`).join('');
      slots();
    } catch (err) { toast(err.message, true); }
  };
  $$('#bo-q').oninput = () => { clearTimeout(timer); timer = setTimeout(search, 250); };
  root.onclick = async e => {
    const add = e.target.closest('[data-add]'), drop = e.target.closest('[data-drop]');
    const id = add?.dataset.add || drop?.dataset.drop;
    if (id) {
      if (state.trio.some(c => c.id === id)) state.trio = state.trio.filter(c => c.id !== id);
      else if (state.trio.length === 3) return toast('Tu as déjà 3 cartes : retires-en une', true);
      else state.trio.push(shown.find(c => c.id === id));
      return slots();
    }
    if (e.target.closest('#bo-go')) {
      $$('#bo-go').disabled = true;
      try {
        await api('/api/bourse', { cards: state.trio.map(c => c.id) });
        state.trio = [];
        toast('📈 Trio validé !');
        gameBourse();
      } catch (err) { toast(err.message, true); slots(); }
    }
  };
  slots();
  search();
}

async function gameQuiz() {
  let g;
  try { g = await api('/api/jeux/quiz', {}); } catch (err) { return toast(err.message, true); }
  if (state.game !== 'quiz' || !stage()) return;
  stage().innerHTML = `<div class="quiz">
      <div class="quiz-zoom"><img src="${esc(g.image)}/high.webp" alt="" draggable="false"></div>
      <div class="quiz-choices">${g.choices.map(n => `<button class="btn" data-q="${esc(n)}">${esc(n)}</button>`).join('')}</div>
      <p class="mg-msg" id="mg-msg">+${state.mini.rewards.quiz} ${coinIcon('pokepieces', true)} par bonne réponse</p></div>`;
  stage().querySelector('.quiz-choices').onclick = async e => {
    const b = e.target.closest('[data-q]');
    if (!b || b.parentNode.dataset.done) return;
    b.parentNode.dataset.done = 1;
    try {
      const r = await api('/api/jeux/quiz', { answer: b.dataset.q });
      stage().querySelectorAll('[data-q]').forEach(x => { x.disabled = true; if (x.dataset.q === r.answer) x.classList.add('good'); else if (x === b) x.classList.add('bad'); });
      stage().querySelector('.quiz-zoom').classList.add('reveal');
      $('#mg-msg').innerHTML = `${r.ok ? '✅ Bravo !' : `❌ C’était <b>${esc(r.answer)}</b>`} <small>${esc(r.card.setName || '')} · ${esc(r.card.classLabel)}</small> ${r.ok ? gainTxt(r) : ''}
        <button class="btn btn-holo" data-action="game" data-k="quiz">Suivante →</button>`;
      drawCap(r);
    } catch (err) { toast(err.message, true); }
  };
}

async function gameDuel(next) {
  let g = next;
  if (!g) try { g = await api('/api/jeux/duel', {}); } catch (err) { return toast(err.message, true); }
  if (state.game !== 'duel' || !stage()) return;
  stage().innerHTML = `<div class="duel">
      <p class="duel-q">Laquelle vaut le plus cher ? ${g.streak ? `<span class="duel-streak">🔥 Série de ${g.streak}</span>` : ''}</p>
      <div class="duel-cards">${g.cards.map((c, i) => `<button class="duel-card" data-d="${i}">
        <div class="card"><img src="${esc(c.image)}/high.webp" alt="${esc(c.name)}" draggable="false"></div>
        <b>${esc(c.name)}</b><small>${esc(c.setName || '')}</small><span class="duel-odds"></span></button>`).join('<span class="duel-vs">VS</span>')}</div>
      <p class="mg-msg" id="mg-msg">+${state.mini.rewards.duel} ${coinIcon('pokepieces', true)} par bonne réponse, bonus à 5, 10 et 20 d’affilée · prix Cardmarket (tendance)</p></div>`;
  stage().querySelector('.duel-cards').onclick = async e => {
    const b = e.target.closest('[data-d]');
    if (!b || b.parentNode.dataset.done) return;
    b.parentNode.dataset.done = 1;
    try {
      const r = await api('/api/jeux/duel', { pick: Number(b.dataset.d) });
      stage().querySelectorAll('[data-d]').forEach((x, i) => {
        x.disabled = true;
        x.classList.add(i === r.rarer ? 'rarer' : 'commoner');
        x.querySelector('.duel-odds').innerHTML = `<b class="duel-price">${esc(r.cards[i].price)}</b><span class="cls cls-${esc(r.cards[i].cls)}">${esc(r.cards[i].classLabel)}</span>`;
      });
      $('#mg-msg').innerHTML = r.ok
        ? `✅ Bien vu ! ${gainTxt(r)} <button class="btn btn-holo" id="duel-next">Continuer →</button>`
        : `❌ Raté${r.lost ? ` : série de ${r.lost} terminée` : ''}. <button class="btn btn-holo" data-action="game" data-k="duel">Rejouer</button>`;
      if (r.ok) $('#duel-next').onclick = () => gameDuel(r.next);
      drawCap(r);
    } catch (err) { toast(err.message, true); }
  };
}

async function gameMemory() {
  let g;
  try { g = await api('/api/jeux/memory', {}); } catch (err) { return toast(err.message, true); }
  if (state.game !== 'memory' || !stage()) return;
  stage().innerHTML = `<div class="memory">
      <p class="mg-msg"><span id="mem-moves">0 coup</span> · jusqu’à +${state.mini.rewards.memoryMax} ${coinIcon('pokepieces', true)} en 8 coups</p>
      <div class="mem-grid">${Array.from({ length: g.size }, (_, i) => `<button class="mem" data-m="${i}"><span class="mem-back">${LOGO}</span></button>`).join('')}</div>
      <p class="mg-msg" id="mg-msg"></p></div>`;
  let busy = false, hide = null;
  const cell = i => stage().querySelector(`[data-m="${i}"]`);
  const show = (i, image) => { const c = cell(i); c.classList.add('up'); c.innerHTML = `<div class="card"><img src="${esc(image)}/low.webp" alt="" draggable="false"></div>`; };
  const down = i => { const c = cell(i); c.classList.remove('up'); c.innerHTML = `<span class="mem-back">${LOGO}</span>`; };
  stage().querySelector('.mem-grid').onclick = async e => {
    const b = e.target.closest('[data-m]');
    if (!b || busy || b.classList.contains('up')) return;
    if (hide) { hide(); hide = null; }
    busy = true;
    try {
      const r = await api('/api/jeux/memory', { flip: Number(b.dataset.m) });
      show(r.i, r.image);
      $('#mem-moves').textContent = `${r.moves} coup${r.moves > 1 ? 's' : ''}`;
      if (r.j !== undefined) {
        if (r.match) { cell(r.i).classList.add('found'); cell(r.j).classList.add('found'); }
        else { const t = setTimeout(() => { down(r.i); down(r.j); hide = null; }, 900); hide = () => { clearTimeout(t); down(r.i); down(r.j); }; }
      }
      if (r.done) {
        $('#mg-msg').innerHTML = `🎉 Terminé en ${r.moves} coups ! ${gainTxt(r)} <button class="btn btn-holo" data-action="game" data-k="memory">Rejouer</button>`;
        drawCap(r);
      }
    } catch (err) { toast(err.message, true); }
    busy = false;
  };
}

// Fenêtre de confirmation du site (à la place de confirm() du navigateur). Renvoie une promesse : true si on valide.
// Avec form: true, les champs (name=…) du html sont renvoyés : { nom: valeur } si on valide, false sinon.
function ask({ title, text = '', html = '', ok = 'Valider', cancel = 'Annuler', emoji = '', danger = false, form = false }) {
  return new Promise(resolve => {
    document.getElementById('ask')?.remove();
    const d = document.createElement('div');
    d.id = 'ask';
    d.className = 'gift-overlay';
    d.innerHTML = `<div class="gift-card ask-card" role="dialog" aria-modal="true" aria-labelledby="ask-title">
      ${emoji ? `<div class="gift-emoji">${emoji}</div>` : ''}
      <h2 id="ask-title">${esc(title)}</h2>
      ${text ? `<p>${esc(text)}</p>` : ''}${html}
      <div class="ask-actions">
        <button class="btn" data-ask="0">${esc(cancel)}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-holo'}" data-ask="1">${esc(ok)}</button>
      </div></div>`;
    const values = () => Object.fromEntries([...d.querySelectorAll('[name]')].map(i => [i.name, i.value]));
    const close = v => { const out = v && form ? values() : v; d.remove(); document.removeEventListener('keydown', key, true); resolve(out); };
    const key = e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(false); }
      if (e.key === 'Enter' && form && e.target.tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); close(true); }
    };
    d.addEventListener('click', e => {
      if (e.target === d) return close(false);
      const b = e.target.closest('[data-ask]');
      if (b) { e.stopPropagation(); close(b.dataset.ask === '1'); }
    });
    document.addEventListener('keydown', key, true);
    document.body.append(d);
    (form && d.querySelector('input') || d.querySelector('[data-ask="1"]')).focus();
  });
}

async function adminGive(userId, pp, free, reason) {
  const u = state.admin.users.find(x => x.id === userId);
  const parts = [pp ? `${pp > 0 ? '+' : ''}${fmt(pp)} Poképièces` : '', free ? `${free > 0 ? '+' : ''}${free} booster(s) gratuit(s)` : ''].filter(Boolean).join(' et ');
  if (!parts) return toast('Indique des Poképièces ou des boosters', true);
  if (!await ask({ title: `Donner à ${u?.name} ?`, text: parts, ok: 'Donner', emoji: '🎁' })) return;
  try {
    const r = await api('/api/admin/give', { userId, pokepieces: pp, freePacks: free, reason });
    toast(`${r.name} : ${parts}`);
    if (u) Object.assign(u, { pokepieces: r.pokepieces, freePacks: r.freePacks });
    if (state.me && u?.discordId === state.me.discordId) { setBalance('pokepieces', r.pokepieces); syncFree(r); }
    drawAdminUsers();
    loadAdminLog();
  } catch (err) { toast(err.message, true); }
}

async function loadOpens(reset) {
  const el = $('#admin-opens');
  if (!el) return;
  if (reset) { state.admin.opens = []; el.innerHTML = ''; }
  const last = state.admin.opens.at(-1);
  const qs = new URLSearchParams({ limit: 30, ...(state.admin.user ? { user: state.admin.user } : {}), ...(last ? { before: last.id } : {}) });
  const rows = await api(`/api/admin/opens?${qs}`);
  state.admin.opens.push(...rows);
  const who = state.admin.user && state.admin.users?.find(u => u.id === state.admin.user);
  $('#admin-opens-filter').innerHTML = who
    ? `<div class="chips"><span class="chip active">${esc(who.name)}</span><button class="chip" data-action="admin-filter" data-user="">✕ Tous les joueurs</button></div>` : '';
  el.insertAdjacentHTML('beforeend', rows.map(o => `
    <div class="open-row">
      ${avatarHTML(o)}
      <div class="or-main">
        <div><b><a class="plink" href="#/profil/${o.userId}">${esc(o.name)}</a></b> · ${esc(o.setName)}${o.count > 1 ? ` · <b>x${o.count}</b>` : ''}</div>
        <small>${ago(o.at)} · ${o.freeUsed ? `🎁 ${o.freeUsed} gratuit${o.freeUsed > 1 ? 's' : ''}` : ''}${o.freeUsed && o.paidPP ? ' + ' : ''}${o.paidPP ? `${fmt(o.paidPP)} Poképièces` : ''}${o.nbCards ? ` · ${o.nbCards} cartes` : ''}</small>
        ${o.hits.length ? `<div class="or-hits">${o.hits.slice(0, 12).map(c => `<span class="hit" title="${esc(c.name)} · ${esc(c.rarity)}"><img src="${esc(c.image)}/low.webp" alt="" loading="lazy"><i class="cls cls-${esc(c.cls)}">${esc(c.classLabel)}</i></span>`).join('')}${o.hits.length > 12 ? `<span class="hit-more">+${o.hits.length - 12}</span>` : ''}</div>`
          : o.nbCards == null ? '<small class="muted">détail des cartes non enregistré (ancienne ouverture)</small>' : '<small class="muted">pas de holo</small>'}
      </div>
    </div>`).join('') || (reset ? '<p class="empty">Aucune ouverture.</p>' : ''));
  $('#admin-opens-more').innerHTML = rows.length === 30 ? '<button class="btn" data-action="admin-more">Voir plus</button>' : '';
}

async function loadAdminLog() {
  const el = $('#admin-log');
  if (!el) return;
  const rows = await api('/api/admin/log');
  el.innerHTML = rows.map(l => `<div class="log-row"><span>${ago(l.at)}</span><span><b>${esc(l.admin)}</b> → <b>${esc(l.user)}</b> :
    ${[l.pokepieces ? `${l.pokepieces > 0 ? '+' : ''}${fmt(l.pokepieces)} Poképièces` : '', l.freePacks ? `${l.freePacks > 0 ? '+' : ''}${l.freePacks} 🎁` : ''].filter(Boolean).join(', ')}
    ${l.reason ? `<i>« ${esc(l.reason)} »</i>` : ''}</span></div>`).join('') || '<p class="empty">Aucun don pour l\'instant.</p>';
}

// ---------- Collection d'un autre joueur : bandeau ----------
function collBanner() {
  if (!state.collUser) return '';
  return `<div class="coll-banner">${avatarHTML(state.collUser)}<span>Tu regardes la collection de <b>${esc(state.collUser.name)}</b></span>
    <a class="chip" href="#/profil/${state.collUser.id}">Profil</a><button class="chip" data-action="my-collection">Ma collection</button></div>`;
}

// ---------- Profils ----------
async function loadMyShowcase() {
  try { const p = await api(`/api/profile?id=${state.me.id}`); state.myShowcase = p.showcase.map(c => c.id); state.myFav = p.custom.fav?.id || ''; } catch { state.myShowcase = []; }
}

async function viewProfile(id) {
  const v = $('#view');
  v.innerHTML = '<p class="empty">Chargement du profil…</p>';
  let p;
  try { p = await api(`/api/profile?id=${id}`); } catch (e) { v.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  if (p.isMe) { state.myShowcase = p.showcase.map(c => c.id); state.myFav = p.custom.fav?.id || ''; }
  const cu = p.custom;
  state.profileCards = [...(cu.fav ? [cu.fav] : []), ...p.showcase, ...p.wishlist.map(c => ({ ...c, wished: true })), ...p.pulls].map(c => ({ ...c, mine: p.isMe && !c.wished }));
  const since = new Date(p.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  v.innerHTML = `
    <section class="profile-head pb-${esc(cu.banner)}" style="--pc:${PROFILE_COLORS[cu.color] || PROFILE_COLORS.violet}">
      <div class="ph-avatar">${avatarHTML(p, 'avatar big')}</div>
      <div class="ph-info">
        <h1>${esc(p.name)} ${p.isAdmin ? '<span class="cls cls-UR">admin</span>' : ''}${p.badge ? ` ${badgeHTML(p.badge, p.badgeColor)}` : ''}</h1>
        <p class="sub">Membre depuis le ${since}${cu.type ? ` · <span class="ph-type">${TYPE_EMOJI[cu.type] || ''} Type ${esc(cu.type)}</span>` : ''}</p>
        ${p.huntsWon || p.godPacks || p.setsDone?.length ? `<p class="ph-trophies">${p.setsDone?.length ? `<span class="trophy trophy-sets" title="${esc(p.setsDone.map(x => x.name).join(', '))}">📚 ${p.setsDone.length} extension${p.setsDone.length > 1 ? 's' : ''} complète${p.setsDone.length > 1 ? 's' : ''}</span>` : ''}${p.godPacks ? `<span class="trophy trophy-god">🌟 ${p.godPacks} god pack${p.godPacks > 1 ? 's' : ''}</span>` : ''}${p.huntsWon ? `<span class="trophy trophy-hunt">🎯 ${p.huntsWon} chasse${p.huntsWon > 1 ? 's' : ''} gagnée${p.huntsWon > 1 ? 's' : ''}</span>` : ''}</p>` : ''}
        ${cu.bio ? `<p class="ph-bio">${esc(cu.bio)}</p>` : ''}
        ${p.badgeNote ? `<p class="badge-note"${p.badgeColor ? ` style="--fc:${esc(p.badgeColor)}"` : ''}>⚠️ ${esc(p.badgeNote)}</p>` : ''}
        <div class="ph-actions">
          ${p.isMe ? '<a class="btn" href="#/echanges">⇄ Mes échanges</a><button class="btn" data-action="logout">Se déconnecter</button>'
            : `<a class="btn btn-holo" href="#/echange/${p.id}">⇄ Proposer un échange</a>`}
          <button class="btn" data-action="view-collection" data-user="${p.id}" data-name="${esc(p.name)}">📚 Voir la collection</button>
          <button class="btn" data-action="copy-link">🔗 Copier le lien</button>
        </div>
      </div>
      ${cu.fav ? `<button class="ph-fav" data-action="zoom-profile" data-id="${esc(cu.fav.id)}" title="Carte fétiche">${cardHTML(cu.fav)}<span>💖 Carte fétiche</span></button>` : ''}
    </section>
    ${p.isMe ? `<details class="ph-custom"><summary>🎨 Personnaliser mon profil</summary>
      <form data-form="profile">
        <label class="pc-bio">Bio <small class="muted bio-count">${cu.bio.length}/160</small>
          <textarea name="bio" maxlength="160" rows="2" placeholder="Quelques mots sur toi, ta carte rêvée…">${esc(cu.bio)}</textarea></label>
        <fieldset><legend>Couleur</legend>
          ${Object.entries(PROFILE_COLORS).map(([k, c]) => `<label class="swatch-r" title="${k}"><input type="radio" name="pcolor" value="${k}" ${cu.color === k ? 'checked' : ''}><span style="--sw:${c}"></span></label>`).join('')}
        </fieldset>
        <fieldset><legend>Bannière</legend>
          ${Object.entries(PROFILE_BANNERS).map(([k, l]) => `<label class="banner-r"><input type="radio" name="banner" value="${k}" ${cu.banner === k ? 'checked' : ''}><span class="pb-${k}">${l}</span></label>`).join('')}
        </fieldset>
        <label class="pc-type">Type préféré<select name="ptype"><option value="">Aucun</option>${PROFILE_TYPES.map(t => `<option ${cu.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <label class="pc-dm"><input type="checkbox" name="dm" ${p.dm !== false ? 'checked' : ''}> 📩 Recevoir un message privé Discord pour mes échanges et mes enchères</label>
        <p class="small muted">💖 Carte fétiche : ouvre une de tes cartes et touche « Choisir comme carte fétiche ».</p>
        <button class="btn btn-holo">Enregistrer</button>
      </form></details>` : ''}
    <div class="ph-stats">
      <div><b>${(p.completion * 100).toFixed(1).replace('.', ',')} %</b><span>${fmt(p.distinctCards)} / ${fmt(p.catalogSize)} cartes uniques</span></div>
      <div><b>${fmt(p.totalCards)}</b><span>cartes en tout</span></div>
      <div class="${p.badge ? 'stat-flag' : ''}"><b>${fmt(p.packs)}</b><span>boosters ouverts</span></div>
      <div><b>${fmt(p.trades)}</b><span>échanges</span></div>
      ${luckTile(p.luck, p.luckMin)}
    </div>
    <h2>⭐ ${p.isMe ? 'Ma vitrine' : 'Sa vitrine'} <small class="muted">${p.showcase.length}/6</small></h2>
    <div class="vitrine">${p.showcase.map(c => `<button data-action="zoom-profile" data-id="${esc(c.id)}">${cardHTML(c)}</button>`).join('')
      || `<p class="empty">${p.isMe ? 'Ta vitrine est vide. Ouvre une de tes cartes (classeur ou ouverture) et touche « ⭐ Mettre dans ma vitrine ».' : 'Vitrine vide pour l\'instant.'}</p>`}</div>
    <h2>❤️ ${p.isMe ? 'Ma wishlist' : 'Sa wishlist'} <small class="muted">${p.wishlist.length}</small></h2>
    <div class="grid">${p.wishlist.map(c => `<button data-action="zoom-profile" data-id="${esc(c.id)}">${cardHTML(c, { low: true })}</button>`).join('')
      || `<p class="empty">${p.isMe ? 'Ouvre une carte et touche « ❤️ Ajouter à ma wishlist » pour la rechercher.' : 'Wishlist vide.'}</p>`}</div>
    <h2>✨ Derniers gros tirages</h2>
    <div class="grid">${p.pulls.map(c => `<button data-action="zoom-profile" data-id="${esc(c.id)}">${cardHTML(c, { low: true })}</button>`).join('') || '<p class="empty">Pas encore de grosse carte.</p>'}</div>`;
}

// Indice de chance : grosses cartes obtenues / attendues avec les vrais taux
const pct = x => `${Math.round(x * 100)} %`;
const lucky = x => Math.round(x * 100) >= 100; // 99,6 % s'affiche 100 % : trèfle, pas tombe
const dec = x => x.toFixed(1).replace('.', ',');
function luckTile(L, min) {
  if (!L || L.luck === null || L.packs < min) {
    return `<div class="luck-tile"><b>🍀 ?</b><span>Indice de chance : encore ${fmt(Math.max(1, min - (L?.packs || 0)))} boosters à ouvrir</span></div>`;
  }
  return `<div class="luck-tile ${lucky(L.luck) ? 'lucky' : 'cursed'}" title="Sur ${fmt(L.packs)} boosters (sans les dorés ni celui du jour)">
    <b>${lucky(L.luck) ? '🍀' : '🪦'} ${pct(L.luck)}</b>
    <span>chance · ${fmt(L.ultra)} ultra rares pour ${dec(L.ultraExpected)} attendues${L.topExpected >= 0.5 ? ` · ${fmt(L.top)} SIR / hyper rares pour ${dec(L.topExpected)}` : ''}</span></div>`;
}

// ---------- Missions, succès, série de connexion ----------
const rewardText = r => [r.pp ? `+${fmt(r.pp)} Poképièces` : '', r.free ? `+${r.free} 🎁` : '', r.gold ? `+${r.gold} ✨ doré${r.gold > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
const dur = ms => { const h = Math.floor(ms / 3_600_000), d = Math.floor(h / 24); return d ? `${d} j ${h % 24} h` : `${h} h ${Math.floor(ms / 60_000) % 60} min`; };

async function refreshMissions() {
  try {
    const m = await api('/api/missions');
    state.missions = m;
    state.claimable = m.claimable;
    const b = $('#mission-badge');
    if (b) { b.hidden = !m.claimable; b.textContent = m.claimable || ''; }
    return m;
  } catch { return null; }
}

async function viewMissions() {
  const v = $('#view');
  if (!state.missions) v.innerHTML = '<p class="empty">Chargement…</p>';
  const m = await refreshMissions();
  if (!m) return;
  const mission = x => {
    const done = x.progress >= x.goal;
    return `<div class="mission ${x.claimed ? 'claimed' : done ? 'ready' : ''}">
      <div class="m-main"><b>${esc(x.label)}</b>${x.desc ? `<small>${esc(x.desc)}</small>` : ''}
        <div class="m-bar"><i style="width:${(x.progress / x.goal * 100).toFixed(0)}%"></i></div>
        <small>${fmt(x.progress)} / ${fmt(x.goal)} · ${rewardText(x.reward)}</small></div>
      ${x.claimed ? '<span class="m-done">✓</span>' : `<button class="btn ${done ? 'btn-gold' : ''}" data-action="claim" data-key="${x.key}" ${done ? '' : 'disabled'}>Récupérer</button>`}
    </div>`;
  };
  const bonus = b => `<div class="mission bonus ${b.claimed ? 'claimed' : b.ready ? 'ready' : ''}">
    <div class="m-main"><b>🎁 ${esc(b.label)}</b><small>${rewardText(b.reward)}</small></div>
    ${b.claimed ? '<span class="m-done">✓</span>' : `<button class="btn ${b.ready ? 'btn-gold' : ''}" data-action="claim" data-key="${b.key}" ${b.ready ? '' : 'disabled'}>Récupérer</button>`}</div>`;
  const st = m.streak;
  const achDone = m.achievements.filter(a => a.claimed).length;
  v.innerHTML = `<h1>Missions & succès</h1><p class="sub">Reviens chaque jour : série de connexion, missions et succès donnent des Poképièces, des boosters gratuits et des boosters dorés.</p>
    <section class="streak">
      <div class="streak-head"><b>🔥 Série de connexion</b><span>${st.canClaim ? `Jour ${st.next} à récupérer` : `Jour ${st.day} récupéré, reviens demain`}</span></div>
      <div class="streak-days">${st.rewards.map((r, i) => {
        const d = i + 1, got = st.canClaim ? d < st.next : d <= st.day, today = st.canClaim && d === st.next;
        return `<div class="sd ${got ? 'got' : ''} ${today ? 'today' : ''} ${d === 7 ? 'gold' : ''}"><small>J${d}</small><b>${r.gold ? '✨' : `+${r.pp}`}</b><span>${r.gold ? `doré + ${r.pp}` : 'P'}</span></div>`;
      }).join('')}</div>
      ${st.canClaim ? `<button class="btn btn-gold" data-action="claim" data-key="streak">Récupérer le jour ${st.next}</button>` : ''}
      <small class="muted">Un jour manqué, et la série repart au jour 1.</small>
    </section>
    <h2>📅 Missions du jour <small class="muted">· nouvelles dans ${dur(m.dailyResetIn)}</small></h2>
    ${m.daily.map(mission).join('')}${bonus(m.dailyBonus)}
    <h2>🗓️ Missions de la semaine <small class="muted">· nouvelles dans ${dur(m.weeklyResetIn)}</small></h2>
    ${m.weekly.map(mission).join('')}${bonus(m.weeklyBonus)}
    <h2>🏆 Succès <small class="muted">${achDone} / ${m.achievements.length}</small></h2>
    <div class="achievements">${[...m.achievements].sort((a, b) => (a.claimed - b.claimed) || ((b.progress >= b.goal) - (a.progress >= a.goal))).map(mission).join('')}</div>`;
}

// ---------- Wishlist ----------
async function loadMyWish() {
  try { state.myWish = new Set((await api('/api/wishlist')).map(c => c.id)); } catch { state.myWish = new Set(); }
}

// ---------- Échanges ----------
const TRADE_STATUS = { pending: 'En attente', accepted: '✅ Accepté', refused: '❌ Refusé', cancelled: 'Annulé' };

async function viewTrades() {
  const v = $('#view');
  v.innerHTML = `<h1>Échanges</h1>${marketTabs('echanges')}<p class="sub">Échange des cartes (et des Poképièces) avec les autres joueurs.</p>
    <div class="trade-new"><label>Proposer un échange à
      <select id="trade-to"><option value="">Choisis un joueur…</option></select></label></div>
    <div id="trades"><p class="empty">Chargement…</p></div>`;
  const [players, trades] = await Promise.all([api('/api/players'), api('/api/trades')]);
  $('#trade-to').insertAdjacentHTML('beforeend', players.filter(x => x.id !== state.me.id)
    .map(x => `<option value="${x.id}">${esc(x.name)} (${fmt(x.distinct_cards)} cartes)</option>`).join(''));
  $('#trade-to').addEventListener('change', e => { if (e.target.value) location.hash = `#/echange/${e.target.value}`; });
  state.trades = trades;
  const side = (cards, pp) => `<div class="tr-cards">${cards.map(c => `<div class="tr-card" title="${esc(c.name)} · ${esc(c.setName || '')}">${cardHTML(c, { low: true, qty: c.n })}</div>`).join('')}
    ${pp ? `<div class="tr-pp">${coinIcon('pokepieces', true)} ${fmt(pp)}</div>` : ''}${!cards.length && !pp ? '<span class="muted">rien</span>' : ''}</div>`;
  const row = t => {
    const other = t.mine ? t.to : t.from;
    return `<article class="trade ${t.status}">
      <div class="tr-head">${avatarHTML(other)}<span>${t.mine ? 'Proposé à' : 'Proposé par'} <a class="plink" href="#/profil/${other.id}">${esc(other.name)}</a></span>
        <small>${ago(t.updatedAt)} · ${TRADE_STATUS[t.status]}</small></div>
      ${t.message ? `<p class="tr-msg">« ${esc(t.message)} »</p>` : ''}
      <div class="tr-sides">
        <div><small>${t.mine ? 'Tu donnes' : `${esc(t.from.name)} donne`}</small>${side(t.give, t.givePP)}</div>
        <div class="tr-arrow">⇄</div>
        <div><small>${t.mine ? `Tu reçois` : 'Tu donnes'}</small>${side(t.want, t.wantPP)}</div>
      </div>
      ${t.status === 'pending' ? `<div class="tr-actions">${t.mine
        ? `<button class="btn" data-action="trade-act" data-act="cancel" data-id="${t.id}">Annuler</button>`
        : `<button class="btn btn-holo" data-action="trade-act" data-act="accept" data-id="${t.id}">Accepter</button>
           <button class="btn" data-action="trade-act" data-act="refuse" data-id="${t.id}">Refuser</button>`}</div>` : ''}
    </article>`;
  };
  const pending = trades.filter(t => t.status === 'pending'), done = trades.filter(t => t.status !== 'pending');
  $('#trades').innerHTML = `
    <h2>En cours (${pending.length})</h2>${pending.map(row).join('') || '<p class="empty">Aucun échange en cours.</p>'}
    <h2>Historique</h2>${done.map(row).join('') || '<p class="empty">Pas encore d\'échange terminé.</p>'}`;
}

// Échanges et enchères : deux pages sous le même onglet
const marketTabs = cur => `<div class="seg market-tabs">${[['echanges', '⇄ Échanges'], ['encheres', '🔨 Enchères']]
  .map(([k, l]) => `<a href="#/${k}" class="${cur === k ? 'on' : ''}">${l}</a>`).join('')}</div>`;

// ---------- Enchères ----------
const timeLeft = ms => (ms <= 0 ? 'terminée' : ms < 60_000 ? `${Math.ceil(ms / 1000)} s` : dur(ms));
async function viewAuctions() {
  const v = $('#view');
  if (!state.auctions) v.innerHTML = `<h1>Enchères</h1>${marketTabs('encheres')}<p class="empty">Chargement…</p>`;
  try { state.auctions = await api('/api/auctions'); } catch (e) { v.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  state.auctionsAt = Date.now();
  drawAuctions();
}
function drawAuctions() {
  const v = $('#view'), A = state.auctions;
  if (!A || route() !== 'encheres') return;
  const r = A.rules, since = Date.now() - state.auctionsAt;
  const tile = a => {
    const ms = a.endsIn - since, soon = a.status === 'open' && ms < 5 * 60_000;
    const price = a.topBid ?? a.startPrice;
    return `<article class="auction ${a.status}${a.leading ? ' leading' : ''}${a.mine ? ' mine' : ''}">
      <button class="auc-card" data-action="zoom-auction" data-id="${a.id}">${cardHTML(a.card, { low: true })}</button>
      <div class="auc-body">
        <b class="auc-name">${esc(a.card.name)}</b>
        <small class="muted">${esc(a.card.setName || '')}${a.card.classLabel ? ` · ${esc(a.card.classLabel)}` : ''}</small>
        <div class="auc-price">${coinIcon('pokepieces', true)} <b>${fmt(price)}</b> <small class="muted">${a.bids ? `${a.bids} offre${a.bids > 1 ? 's' : ''}` : 'prix de départ'}</small></div>
        <small>${a.status === 'open' ? `<span class="${soon ? 'auc-soon' : ''}">⏳ ${timeLeft(ms)}</span>` : a.status === 'sold' ? `✅ Vendue à ${esc(a.top?.name || '?')}` : a.status === 'unsold' ? 'Pas d\'offre' : 'Retirée'}
          · par <a class="plink" href="#/profil/${a.seller.id}">${esc(a.seller.name)}</a></small>
        ${a.status === 'open' && a.top ? `<small>${a.leading ? '🏆 <b>Tu es en tête</b>' : `En tête : ${esc(a.top.name)}`}</small>` : ''}
        ${a.status !== 'open' ? '' : a.mine
          ? (a.bids ? '<small class="muted">Ta vente</small>' : `<button class="btn" data-action="auction-cancel" data-id="${a.id}">Retirer ma vente</button>`)
          : a.leading ? '' : `<button class="btn btn-holo" data-action="auction-bid" data-id="${a.id}">Enchérir · ${fmt(a.minBid)}</button>`}
      </div>
    </article>`;
  };
  const mineOpen = A.open.filter(a => a.mine || a.leading), others = A.open.filter(a => !a.mine && !a.leading);
  v.innerHTML = `<h1>Enchères</h1>${marketTabs('encheres')}
    <p class="sub">Vends tes cartes au plus offrant en Poképièces. Pour vendre : ouvre une carte de ton classeur et touche « 🔨 Mettre aux enchères ».</p>
    <p class="small muted auc-rules">Ton offre est débitée tout de suite et rendue si quelqu'un te dépasse · chaque offre dépasse la précédente d'au moins ${r.stepPct} %
      · une offre dans les ${Math.round(r.snipeMs / 60000)} dernières minutes prolonge la vente · ${r.feePct} % de frais sur le prix de vente · ${r.maxOpen} ventes en cours au plus par joueur</p>
    ${mineOpen.length ? `<h2>🙋 Mes ventes et mes offres</h2><div class="auctions">${mineOpen.map(tile).join('')}</div>` : ''}
    <h2>🔨 En cours <small class="muted">${others.length}</small></h2>
    <div class="auctions">${others.map(tile).join('') || '<p class="empty">Aucune vente en cours. Lance la première !</p>'}</div>
    ${A.mine.length ? `<h2>📜 Mes enchères terminées</h2><div class="auctions">${A.mine.map(tile).join('')}</div>` : ''}
    ${A.recent.length ? `<h2>✅ Dernières ventes</h2><div class="auctions">${A.recent.map(tile).join('')}</div>` : ''}`;
}
// Compte à rebours, et rechargement régulier (offres des autres, ventes terminées)
setInterval(() => {
  if (route() !== 'encheres' || !state.auctions || document.hidden || document.getElementById('ask')) return;
  if (Date.now() - state.auctionsAt > 15_000 || state.auctions.open.some(a => a.endsIn - (Date.now() - state.auctionsAt) <= 0)) viewAuctions();
  else drawAuctions();
}, 1000);

async function auctionNew(id) {
  const c = state.binderCards?.find(x => x.id === id) || opening?.cards?.find(x => x.id === id) || state.profileCards?.find(x => x.id === id);
  const r = state.auctions?.rules || { durations: [1, 6, 24, 48], feePct: 5 };
  const sug = c?.sell ? Math.max(1, c.sell) : 10;
  const f = await ask({
    title: `Vendre ${c?.name || 'cette carte'} aux enchères ?`, emoji: '🔨', ok: 'Mettre en vente', form: true,
    text: `La carte quitte ton classeur pendant la vente. Si personne n'enchérit, elle revient. ${r.feePct} % de frais sur le prix de vente.`,
    html: `<div class="ask-form">
      <label>Prix de départ (Poképièces)<input name="price" type="number" inputmode="numeric" min="1" step="1" value="${sug}"></label>
      <label>Durée<select name="hours">${r.durations.map(h => `<option value="${h}" ${h === 24 ? 'selected' : ''}>${h} h</option>`).join('')}</select></label>
    </div>`,
  });
  if (!f) return;
  try {
    await api('/api/auctions', { cardId: id, price: Math.trunc(Number(f.price)), hours: Number(f.hours) });
    toast('🔨 Carte mise aux enchères !');
    zoom.hidden = true;
    const bc = state.binderCards?.find(x => x.id === id);
    if (bc) { bc.qty = Math.max(0, bc.qty - 1); if (route() === 'classeur') drawBinder(); }
    state.auctions = null;
    location.hash = '#/encheres';
  } catch (err) { toast(err.message, true); }
}
async function auctionBid(id) {
  const a = state.auctions.open.find(x => x.id === id);
  if (!a) return;
  const f = await ask({
    title: `Enchérir sur ${a.card.name}`, emoji: '🔨', ok: 'Enchérir', form: true,
    text: `Offre minimum : ${fmt(a.minBid)} Poképièces. Elle est débitée tout de suite et rendue si quelqu'un te dépasse.`,
    html: `<div class="ask-form"><label>Ton offre (Poképièces)<input name="amount" type="number" inputmode="numeric" min="${a.minBid}" step="1" value="${a.minBid}"></label></div>`,
  });
  if (!f) return;
  try {
    const r = await api('/api/auctions/bid', { id, amount: Math.trunc(Number(f.amount)) });
    setBalance('pokepieces', r.pokepieces);
    toast('🏆 Tu es en tête !');
  } catch (err) { toast(err.message, true); }
  viewAuctions();
}

// Préparer un échange avec un joueur : on choisit ses cartes et les siennes
async function viewTradeBuilder(otherId) {
  const v = $('#view');
  v.innerHTML = '<p class="empty">Chargement des collections…</p>';
  const [other, mine, theirs] = await Promise.all([
    api(`/api/profile?id=${otherId}`), api('/api/collection?set=all'), api(`/api/collection?set=all&user=${otherId}`),
  ]);
  if (other.isMe) { location.hash = '#/echanges'; return; }
  const owned = d => expandAll(d).filter(c => c.qty > 0);
  const tb = state.tb = { other, otherWish: new Set(other.wishlist.map(c => c.id)), give: [], want: [], pools: { give: owned(mine), want: owned(theirs) }, q: { give: '', want: '' }, dbl: { give: true, want: false } };
  v.innerHTML = `<h1>Échange avec ${esc(other.name)}</h1>
    <p class="sub">Choisis ce que tu donnes et ce que tu demandes. ${esc(other.name)} devra accepter.</p>
    <div class="tb">
      ${['give', 'want'].map(k => `<section class="tb-side">
        <h2>${k === 'give' ? '🎁 Tu donnes' : `🙏 Tu demandes à ${esc(other.name)}`}</h2>
        <div class="tb-picked" id="tb-picked-${k}"></div>
        <label class="tb-pp">${coinIcon('pokepieces', true)} Poképièces<input type="number" min="0" step="1" id="tb-pp-${k}" placeholder="0"></label>
        <div class="tb-tools"><input type="search" class="binder-search" id="tb-q-${k}" placeholder="Chercher une carte…">
          <label class="tb-dbl"><input type="checkbox" id="tb-dbl-${k}" ${tb.dbl[k] ? 'checked' : ''}> doubles seulement</label></div>
        <div class="tb-pool" id="tb-pool-${k}"></div>
      </section>`).join('')}
    </div>
    <label class="tb-msg">Message (facultatif)<input id="tb-msg" maxlength="140" placeholder="ex. ton Dracaufeu contre mes 2 holos ?"></label>
    <div class="tb-send"><button class="btn btn-holo" data-action="trade-send">Envoyer la proposition</button>
      <a class="btn" href="#/profil/${other.id}">Annuler</a></div>`;
  for (const k of ['give', 'want']) {
    $(`#tb-q-${k}`).addEventListener('input', e => { tb.q[k] = e.target.value; drawPool(k); });
    $(`#tb-dbl-${k}`).addEventListener('change', e => { tb.dbl[k] = e.target.checked; drawPool(k); });
    drawPool(k); drawPicked(k);
  }
}

// Cartes voulues : dans « Tu donnes », celles de sa wishlist ; dans « Tu demandes », celles de la mienne
const wished = (k, c) => (k === 'give' ? state.tb.otherWish : state.myWish)?.has(c.id) ? 1 : 0;
function drawPool(k) {
  const tb = state.tb, q = norm(tb.q[k]).trim();
  const picked = id => tb[k].filter(x => x === id).length;
  const list = tb.pools[k].filter(c => !c.locked && (!tb.dbl[k] || c.qty > 1) && (!q || norm(c.name).includes(q)) && picked(c.id) < c.qty)
    .sort((a, b) => (wished(k, b) - wished(k, a)) || (rankOf(a) - rankOf(b))).slice(0, 60);
  $(`#tb-pool-${k}`).innerHTML = list.map(c => `<button data-action="tb-add" data-k="${k}" data-id="${esc(c.id)}" title="${esc(c.name)} · ${esc(c.setName)}">
    ${cardHTML(c, { low: true, qty: c.qty - picked(c.id) })}${wished(k, c) ? '<span class="wish-badge">❤️</span>' : ''}</button>`).join('')
    || `<p class="empty">${tb.dbl[k] ? 'Aucun double. Décoche « doubles seulement ».' : 'Aucune carte.'}</p>`;
}

function drawPicked(k) {
  const tb = state.tb;
  const counts = new Map();
  for (const id of tb[k]) counts.set(id, (counts.get(id) || 0) + 1);
  $(`#tb-picked-${k}`).innerHTML = counts.size ? [...counts].map(([id, n]) => {
    const c = tb.pools[k].find(x => x.id === id);
    return `<button data-action="tb-remove" data-k="${k}" data-id="${esc(id)}" title="Retirer">${cardHTML(c, { low: true, qty: n })}<span class="tb-x">✕</span></button>`;
  }).join('') : '<p class="muted">Touche une carte en dessous pour l\'ajouter.</p>';
}

// ---------- Classement ----------
async function viewBoard() {
  const v = $('#view');
  v.innerHTML = '<h1>Classement</h1><p class="sub">Les meilleurs collectionneurs et les plus chanceux.</p><div class="boards" id="boards"></div>';
  const { coins, cards, luck = [], luckMin = 30, week = [], value = [], sets = [], trophies = [], weekEndsIn = 0 } = await api('/api/leaderboard');
  const list = (rows, val, from = 1) => rows.length ? rows.map((r, i) => `
    <a class="row" href="${r.id ? `#/profil/${r.id}` : `#/classement`}"><span class="rank">${i + from}</span>${avatarHTML(r)}<span class="name">${esc(r.name)}</span><span class="val">${val(r)}</span></a>`).join('')
    : '<p class="empty">Personne pour l\'instant.</p>';
  const podium = week.slice(0, 3);
  $('#boards').innerHTML = `
    <section class="board board-week"><h2>🏆 Hits de la semaine <small class="muted">· fin dans ${dur(weekEndsIn)}</small></h2>
      <p class="small muted board-note">Ultra rares ou mieux tirées depuis lundi · le podium est annoncé sur Discord chaque lundi</p>
      ${podium.length ? `<div class="podium">${[1, 0, 2].filter(i => podium[i]).map(i => { const r = podium[i]; return `<a class="pod pod-${i + 1}" href="#/profil/${r.id}">
        <div class="pod-card">${cardHTML(r.best, { low: true })}</div>${avatarHTML(r)}<b>${esc(r.name)}</b><span>${['🥇', '🥈', '🥉'][i]} ${r.hits} hit${r.hits > 1 ? 's' : ''}</span></a>`; }).join('')}</div>` : ''}
      ${week.length > 3 ? list(week.slice(3), r => `${r.hits} hit${r.hits > 1 ? 's' : ''}`, 4) : week.length ? '' : '<p class="empty">Pas encore de grosse carte cette semaine.</p>'}</section>
    <section class="board"><h2>💎 Plus gros classeurs</h2><p class="small muted board-note">Valeur de revente de toutes les cartes possédées</p>${list(value, r => `${coinIcon('pokepieces', true)}${fmt(r.value)}`)}</section>
    <section class="board"><h2>📗 Extensions complètes</h2>${list(sets, r => (r.done ? `${r.done} complète${r.done > 1 ? 's' : ''}` : `<span title="${esc(r.bestSet || '')}">meilleure : ${Math.floor(r.best * 100)} %</span>`))}</section>
    <section class="board"><h2>🎖️ Trophées</h2><p class="small muted board-note">Chasses de la semaine gagnées et god packs</p>${list(trophies, r => [r.hunts ? `🎯 ${r.hunts}` : '', r.gods ? `🌟 ${r.gods}` : ''].filter(Boolean).join(' · '))}</section>
    ${coins ? `<section class="board"><h2>💰 Les plus riches du casino</h2>${list(coins, r => `${coinIcon('coins')}${fmt(r.coins)}`)}</section>` : ''}
    <section class="board"><h2>📚 Collectionneurs</h2>${list(cards, r => `${fmt(r.distinct_cards)} cartes`)}</section>
    <section class="board"><h2>🍀 Les plus chanceux</h2>
      <p class="small muted board-note">Ultra rares obtenues par rapport à celles attendues avec les vrais taux · ${luckMin} boosters minimum · 100 % = chance normale</p>
      ${list(luck, r => `<span title="${fmt(r.ultra)} ultra rares pour ${dec(r.ultraExpected)} attendues sur ${fmt(r.packs)} boosters">${lucky(r.luck) ? '🍀' : '🪦'} ${pct(r.luck)}</span>`)}</section>`;
}

// ---------- Ouverture d'un booster ----------
const ov = $('#opening');
let opening = null;

let openBusy = false;
async function openPack(setId, free = false, count = 1, extra = {}) {
  const theme = setId === '__theme';
  const set = theme ? { id: '__theme', name: `Booster ${state.theme?.name || 'du jour'}`, logo: null, pack: { size: 5, price: 0 } }
    : setById(setId);
  const pack = set.pack;
  if (openBusy) return; // une seule ouverture à la fois (évite les doubles clics qui partent en rafale)
  openBusy = true;
  let result;
  try { result = await api('/api/open', theme ? { theme: true } : { setId, free, count, ...extra }); }
  catch (e) { return toast(e.message, true); }
  finally { openBusy = false; }
  setBalance('pokepieces', result.pokepieces);
  syncFree(result);
  for (const k of ['goldPacks', 'pity', 'themeAvailable', 'pocketPacks', 'setPacks']) if (result[k] !== undefined) state.me[k] = result[k];
  renderGold(); renderPocket(); renderTheme(); renderMystery(); refreshMissions();
  if (result.pocketUsed) renderSets();
  const multi = count > 1;
  for (const c of result.packs.flat()) c.mine = true; // cartes que je viens d'obtenir (vitrine possible)
  opening = { set, pack, packs: result.packs, cards: multi ? result.packs.flat() : result.cards, i: 0, revealed: false, setId, multi,
              freeUsed: result.freeUsed, paid: result.paid, special: theme ? 'theme' : extra.gold ? 'gold' : null,
              god: result.packs.map(p => p.length > 0 && p.every(c => c.god)) };
  const hunted = result.packs.flat().find(c => c.hunt);
  if (hunted) {
    opening.hunted = hunted;
    if (state.hunt) state.hunt.winner = { id: state.me.id, name: state.me.name, avatar: state.me.avatar };
    renderHunt();
  }

  ov.hidden = false;
  ov.className = 'opening';
  document.body.style.overflow = 'hidden';
  $('.opening-stage', ov).innerHTML = `
    <div class="pack ${multi ? 'multi' : ''}" data-action="tear">
      <div class="pack-top"></div>
      <div class="pack-body">
        <div class="pack-kind">${multi ? `10 boosters · ${pack.size * 10} cartes` : `Booster · ${pack.size} cartes`}</div>
        ${set.logo ? `<img class="pack-logo" src="${esc(set.logo)}" alt="${esc(set.name)}">` : `<div class="pack-name">${esc(set.name)}</div>`}
        <div class="pack-ball"></div>
      </div>
    </div>`;
  ov.querySelector('.recap')?.remove();
  $('.opening-hint', ov).textContent = multi ? 'Touche pour ouvrir les 10 boosters' : 'Touche le booster pour l\'ouvrir';
  $('.opening-actions', ov).innerHTML = '';
}

function tear() {
  const pack = $('.pack', ov);
  if (!pack || pack.dataset.busy) return;
  pack.dataset.busy = 1;
  pack.classList.add('shake');
  $('.opening-hint', ov).textContent = '';
  // God pack : tout le fond s'illumine dès l'ouverture
  if (opening.god.some(Boolean)) { ov.classList.add('god'); setTimeout(confetti, 700); setTimeout(confetti, 1300); }
  setTimeout(() => { pack.classList.remove('shake'); pack.classList.add('torn'); }, 450);
  setTimeout(() => {
    pack.remove();
    if (opening.multi) return showMulti();
    renderDealActions();
    dealCard();
  }, 1250);
}

// Booster à l'unité : « Aller aux 3 dernières » saute les communes (les grosses cartes sortent à la fin)
const LAST_CARDS = 3;
function renderDealActions() {
  const skip = opening.cards.length > LAST_CARDS && opening.i < opening.cards.length - LAST_CARDS;
  $('.opening-actions', ov).innerHTML = `${skip ? `<button class="btn btn-holo" data-action="skip-last">Aller aux ${LAST_CARDS} dernières</button>` : ''}
    <button class="btn" data-action="reveal-all">Tout révéler</button>`;
}
function skipToLast() {
  const target = opening.cards.length - LAST_CARDS;
  if (opening.i >= target) return;
  $('.flip', ov)?.classList.add('leaving');
  opening.i = target;
  setTimeout(dealCard, 200);
}

function dealCard() {
  const c = opening.cards[opening.i];
  renderDealActions();
  opening.revealed = false;
  ov.classList.remove('rare', 'ultra');
  const glow = c.tier === 'X' || c.tier === 'H' ? `glow-${c.tier}` : '';
  $('.opening-stage', ov).innerHTML = `
    ${opening.god[0] ? '<div class="god-banner">🌟 GOD PACK 🌟</div>' : ''}
    <div class="counter">${opening.i + 1} / ${opening.cards.length}</div>
    <div class="flip enter ${glow} tier-${c.tier}" data-action="flip">
      <div class="back"></div>
      <div class="face">${cardHTML(c)}</div>
    </div>`;
  $('.opening-hint', ov).textContent = glow ? 'Ça brille… touche pour retourner' : 'Touche pour retourner';
}

function flip() {
  const el = $('.flip', ov);
  const c = opening.cards[opening.i];
  if (!opening.revealed) {
    opening.revealed = true;
    el.classList.remove('enter');
    el.classList.add('revealed');
    $('.opening-hint', ov).innerHTML = `${esc(c.name)} · <span class="tier-tag tier-${c.tier}">${TIER[c.tier]}</span>${c.price ? ` · <b class="worth">${euro(c.price)}</b>` : ''}${c.isNew ? ' · <b>Nouvelle !</b>' : ''}${c.bonus ? ' · <b>✨ Holo bonus !</b>' : ''}${c.hunt ? huntWinText() : ''}`;
    if (c.tier === 'H') ov.classList.add('rare');
    if (c.tier === 'X') { ov.classList.add('rare', 'ultra'); setTimeout(confetti, 350); }
    return;
  }
  el.classList.add('leaving');
  opening.i++;
  setTimeout(() => (opening.i < opening.cards.length ? dealCard() : showRecap()), 260);
}

function showRecap() {
  ov.classList.remove('rare', 'ultra');
  ov.classList.add('recap-mode');
  if (opening.cards.some(c => c.tier === 'X')) ov.classList.add('rare');
  ov.querySelector('.recap')?.remove();
  const recap = document.createElement('div');
  recap.className = 'recap';
  recap.innerHTML = opening.cards.map(c => `<div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew, price: true })}</div>`).join('');
  $('.opening-stage', ov).after(recap);
  const news = opening.cards.filter(c => c.isNew).length;
  $('.opening-hint', ov).innerHTML = (opening.god[0] ? '<div class="god-banner">🌟 GOD PACK 🌟</div>' : '')
    + esc(news ? `${news} nouvelle${news > 1 ? 's' : ''} carte${news > 1 ? 's' : ''} dans ton classeur` : 'Que des doubles cette fois')
    + (opening.hunted ? huntWinText() : '') + packWorth(opening.cards);
  renderAgain();
}

function huntWinText() {
  const r = state.hunt?.reward || { pp: 2000, gold: 1 };
  return `<span class="hunt-won-tag">🎯 Carte de la chasse trouvée ! +${fmt(r.pp)} Poképièces et ${r.gold} booster doré</span>`;
}

// ---------- Récap d'une ouverture x10 ----------
const CLASS_RANK = ['RGB', 'HR', 'SIR', 'SH', 'IR', 'UR', 'PIKA', 'H1', 'RH', 'R', 'U', 'C'];
const rankOf = c => { const i = CLASS_RANK.indexOf(c.cls); return i < 0 ? 99 : i; };

function showMulti() {
  const all = opening.cards;
  ov.classList.remove('rare', 'ultra');
  ov.classList.add('recap-mode');
  if (all.some(c => c.tier === 'X')) { ov.classList.add('rare'); setTimeout(confetti, 300); }
  ov.querySelector('.recap')?.remove();
  // Meilleures cartes : holo et mieux, de la plus rare à la moins rare, regroupées si en double
  const best = new Map();
  for (const c of all.filter(c => c.tier === 'X' || c.tier === 'H').sort((a, b) => rankOf(a) - rankOf(b))) {
    const e = best.get(c.id);
    if (e) e.n++; else best.set(c.id, { c, n: 1 });
  }
  const news = new Set(all.filter(c => c.isNew).map(c => c.id)).size;
  const counts = CLASS_RANK.map(k => [k, all.filter(c => c.cls === k).length]).filter(([, n]) => n);
  const recap = document.createElement('div');
  recap.className = 'recap multi-recap';
  recap.innerHTML = `
    ${opening.god.some(Boolean) ? `<div class="god-banner">🌟 GOD PACK ! <small>booster ${opening.god.map((g, i) => (g ? i + 1 : 0)).filter(Boolean).join(', ')}</small></div>` : ''}
    ${opening.hunted ? `<p class="hunt-won">${huntWinText()}</p>` : ''}
    <div class="multi-head">
      <b>${opening.packs.length} boosters · ${all.length} cartes</b>
      <span>${news} nouvelle${news > 1 ? 's' : ''} carte${news > 1 ? 's' : ''} dans ton classeur${opening.freeUsed ? ` · 🎁 ${opening.freeUsed} gratuit${opening.freeUsed > 1 ? 's' : ''}` : ''}${packWorth(all)}</span>
      <div class="multi-counts">${counts.map(([k, n]) => `<span class="cls cls-${k}">${n} ${esc(all.find(c => c.cls === k).classLabel || k)}</span>`).join('')}</div>
    </div>
    <h3 class="multi-title">✨ Meilleures cartes</h3>
    <div class="multi-best">${[...best.values()].map(({ c, n }) => `
      <div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew, qty: n, price: true })}</div>`).join('') || '<p class="empty">Pas de holo cette fois…</p>'}</div>
    <details class="multi-all"><summary>Voir les ${all.length} cartes, booster par booster</summary>
      ${opening.packs.map((p, i) => `<div class="multi-pack${opening.god[i] ? ' god' : ''}"><small>Booster ${i + 1}${opening.god[i] ? ' · 🌟 GOD PACK' : ''}</small><div class="multi-row">${p.map(c =>
        `<div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew, price: true })}</div>`).join('')}</div></div>`).join('')}
    </details>`;
  $('.opening-stage', ov).after(recap);
  $('.opening-hint', ov).textContent = '';
  renderAgain();
}

// Boutons sous le récap : rouvrir (x1 ou x10) en utilisant d'abord les boosters gratuits
function renderAgain() {
  if (opening.special) {
    const again = opening.special === 'gold' && state.me.goldPacks > 0;
    $('.opening-actions', ov).innerHTML = `${again ? `<button class="btn btn-gold" data-action="again-gold">Rouvrir un doré · ✨ ${state.me.goldPacks}</button>` : ''}
      <button class="btn" data-action="close-opening">Fermer</button>`;
    return;
  }
  const n = opening.multi ? 10 : 1;
  const price = opening.pack.price, pk = Math.min(pocketFor(opening.set), n), free = (state.me.freePacks || 0) + pk;
  const toPay = Math.max(0, n - free) * price;
  const can = toPay <= state.me.pokepieces;
  const label = toPay === 0 ? `${pk ? '🎉 offert' : '🎁 gratuit'}${n > 1 ? 's' : ''}` : `${coinIcon('pokepieces', true)}${fmt(toPay)}${free ? ` + 🎁 ${Math.min(free, n)}` : ''}`;
  $('.opening-actions', ov).innerHTML = `
    <button class="btn ${toPay === 0 ? 'btn-gold' : 'btn-holo'}" data-action="again" ${can ? '' : 'disabled'}>Rouvrir${n > 1 ? ' x10' : ''} · ${label}</button>
    <button class="btn" data-action="close-opening">Fermer</button>`;
}

function closeOpening() {
  ov.hidden = true;
  ov.querySelector('.recap')?.remove();
  document.body.style.overflow = '';
  opening = null;
  if (route() === 'boutique') viewShop();
  if (route() === 'classeur') viewBinder();
}

function confetti() {
  const colors = ['#ffd25e', '#7cf7ff', '#ff8fd0', '#b98cff', '#ffffff'];
  for (let i = 0; i < 70; i++) {
    const s = document.createElement('i');
    s.className = 'spark';
    const a = Math.random() * Math.PI * 2, d = 120 + Math.random() * 260;
    s.style.cssText = `left:50%;top:45%;background:${colors[i % colors.length]};--dx:${Math.cos(a) * d}px;--dy:${Math.sin(a) * d}px;--r:${Math.random() * 720}deg;animation-delay:${Math.random() * .15}s`;
    ov.append(s);
    setTimeout(() => s.remove(), 1500);
  }
}

// ---------- Zoom avec effet 3D ----------
const zoom = $('#zoom');
const lockLabel = id => (state.myLocks?.has(id) ? '🔓 Retirer le cadenas' : '🔒 Verrouiller (jamais revendue ni échangée)');
async function loadMyLocks() {
  try { state.myLocks = new Set(await api('/api/locks')); } catch { state.myLocks = new Set(); }
}
function showZoom(c) {
  zoom.hidden = false;
  const backInfo = `
    <div class="cb-logo">${LOGO}</div>
    <b class="cb-name">${esc(c.name)}</b>
    <span class="cls cls-${esc(c.cls)}">${esc(c.rarity || c.classLabel)}</span>
    <dl>
      <dt>Cette carte précise</dt><dd>${fmtOdds(c.odds)}</dd>
      <dt>Une ${esc((c.classLabel || '').toLowerCase())}</dt><dd>${fmtOdds(c.classOdds)}</dd>
      ${c.sell ? `<dt>Revente d'un double</dt><dd>${fmt(c.sell)} Poképièces</dd>` : ''}
      ${c.price ? `<dt>Prix du marché</dt><dd>${euro(c.price)}</dd>` : ''}
    </dl>
    <small>${esc(c.setName || '')} · n°${esc(c.number)}${c.lang === 'en' ? ' · image anglaise' : ''}</small>`;
  zoom.innerHTML = `<div class="zoom-inner">
    <div class="flipcard" data-action="flip-card" title="Touche la carte pour voir ses chances">
      <div class="flip-front">${cardHTML(c)}</div>
      <div class="flip-back">${backInfo}</div>
    </div>
    <div class="zoom-info"><h3>${esc(c.name)}</h3><span class="tier-tag tier-${c.tier}">${esc(c.rarity || TIER[c.tier])}</span>
    <p>${c.setName ? `${esc(c.setName)} · ` : ''}n°${esc(c.number)}${c.qty ? ` · ${c.qty} exemplaire${c.qty > 1 ? 's' : ''}` : c.qty === 0 ? ' · pas encore obtenue' : ''}</p>
    ${c.price ? `<p class="zoom-price">💶 <b>${euro(c.price)}</b> <small>prix Cardmarket (tendance)</small></p>` : ''}
    <p class="small">Touche la carte pour voir ses chances au dos</p>
    <div class="zoom-actions">
      <button class="btn" data-action="wish-toggle" data-id="${esc(c.id)}">${state.myWish?.has(c.id) ? '💔 Retirer de ma wishlist' : '❤️ Ajouter à ma wishlist'}</button>
      <button class="btn" data-action="who-has" data-id="${esc(c.id)}">👥 Qui l'a ?</button>
    </div>
    ${c.setId && (!state.sets.length || state.sets.some(s => s.id === c.setId)) ? `<button class="btn btn-holo vitrine-btn" data-action="go-booster" data-set="${esc(c.setId)}">🎴 Ouvrir un booster ${esc(c.setName || '')}</button>` : ''}
    <div id="who-has"></div>
    ${!state.collUser && (c.qty > 0 || c.mine) ? `<button class="btn vitrine-btn" data-action="lock-toggle" data-id="${esc(c.id)}">${lockLabel(c.id)}</button>` : ''}
    ${!state.collUser && (c.qty > 0 || c.mine) ? `<button class="btn vitrine-btn" data-action="fav-card" data-id="${esc(c.id)}">${state.myFav === c.id ? '💖 Retirer ma carte fétiche' : '💖 Choisir comme carte fétiche'}</button>` : ''}
    ${!state.collUser && (c.qty > 0 || c.mine) ? `<button class="btn vitrine-btn" data-action="auction-new" data-id="${esc(c.id)}">🔨 Mettre aux enchères</button>` : ''}
    ${!state.collUser && (c.qty > 0 || c.mine) ? `<button class="btn vitrine-btn" data-action="showcase-toggle" data-id="${esc(c.id)}">${state.myShowcase?.includes(c.id) ? '✕ Retirer de ma vitrine' : '⭐ Mettre dans ma vitrine'}</button>` : ''}
    </div></div>`;
}
zoom.addEventListener('pointermove', e => {
  const flip = $('.flipcard', zoom);
  if (!flip) return;
  const r = flip.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  const card = $('.flip-front .card', zoom);
  card?.style.setProperty('--mx', `${x * 100}%`);
  card?.style.setProperty('--my', `${y * 100}%`);
  flip.style.setProperty('--ry', `${(x - .5) * 24}deg`);
  flip.style.setProperty('--rx', `${(.5 - y) * 24}deg`);
});
// Fermer seulement en touchant le fond : les boutons (Qui l'a ?, wishlist, cadenas…) gardent la fenêtre ouverte
zoom.addEventListener('click', e => { if (!e.target.closest('.flipcard, .rates-box, .zoom-info')) zoom.hidden = true; });

// ---------- Clics ----------

const HUMAN_ONLY = new Set(['open', 'open10', 'open-gold', 'open-theme', 'tear', 'flip', 'reveal-all', 'skip-last', 'again', 'again-gold', 'sell']);
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  // Ouvrir, déchirer, rouvrir, revendre : seulement avec un vrai clic (pas un clic simulé par un script)
  if (!e.isTrusted && HUMAN_ONLY.has(a)) return;
  if (a === 'open') return openPack(el.dataset.set, el.dataset.free === '1');
  if (a === 'tear') return tear();
  if (a === 'flip') return flip();
  if (a === 'reveal-all') return showRecap();
  if (a === 'skip-last') return skipToLast();
  if (a === 'close-opening') return closeOpening();
  if (a === 'again') { const { setId, multi, set } = opening; ov.classList.remove('recap-mode'); return openPack(setId, state.me.freePacks > 0 || pocketFor(set) > 0, multi ? 10 : 1); }
  if (a === 'open10') return openPack(el.dataset.set, true, 10);
  if (a === 'admin-badge-quick') {
    const f = el.closest('form');
    return adminBadge(Number(el.dataset.user), el.dataset.badge, el.dataset.badge ? f.note.value : '', el.dataset.badge === 'TRICHEUR' ? '#e0213a' : f.color.value);
  }
  if (a === 'badge-swatch') {
    const f = el.closest('form');
    f.color.value = el.dataset.color;
    return badgePreview(f);
  }
  if (a === 'admin-clear-bio') {
    try { await api('/api/admin/clear-bio', { userId: Number(el.dataset.user) }); toast('Bio effacée'); loadAdminUsers(); } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'fav-card') {
    const fav = state.myFav === el.dataset.id ? '' : el.dataset.id;
    try {
      const r = await api('/api/profile/custom', { fav });
      state.myFav = r.fav?.id || '';
      el.textContent = state.myFav === el.dataset.id ? '💖 Retirer ma carte fétiche' : '💖 Choisir comme carte fétiche';
      toast(fav ? '💖 Carte fétiche mise sur ton profil' : 'Carte fétiche retirée');
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'go-booster') {
    zoom.hidden = true;
    state.goSet = el.dataset.set;
    if (route() === 'boutique') return viewShop();
    location.hash = '#/boutique';
    return;
  }
  if (a === 'fav-set') {
    const id = el.dataset.set, on = !state.favs?.has(id);
    try {
      const r = await api('/api/favorites', { setId: id, on });
      state.favs = new Set(r.favorites);
      if (!state.favs.size && state.shopSerie === 'fav') state.shopSerie = state.sets.find(s => s.id === id)?.serie;
      toast(on ? '⭐ Ajouté à tes favoris' : 'Retiré de tes favoris');
      renderSeries(); renderSets();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'pocket-gift') return claimPocketGift(el);
  if (a === 'pocket-shop') return goPocketShop();
  if (a === 'set-gift') return claimSetGift(el);
  if (a === 'set-shop') return goSetShop(el.dataset.set);
  if (a === 'serie') { state.shopSerie = el.dataset.serie; renderSeries(); return renderSets(); }
  if (a === 'rates') return showRates(el.dataset.set);
  if (a === 'admin-quick') return adminGive(Number(el.dataset.user), Number(el.dataset.pp || 0), Number(el.dataset.free || 0), '');
  if (a === 'admin-filter') { state.admin.user = el.dataset.user ? Number(el.dataset.user) : null; await loadOpens(true); $('#opens-title')?.scrollIntoView({ behavior: 'smooth' }); return; }
  if (a === 'admin-more') return loadOpens(false);
  if (a === 'see-cards') { state.binderSet = el.dataset.set; state.filter = 'all'; state.binderSearch = ''; location.hash = '#/classeur'; return; }
  if (a === 'close-zoom') { zoom.hidden = true; return; }
  if (a === 'flip-card') { el.classList.toggle('flipped'); return; }
  if (a === 'zoom-card') return showZoom(opening.cards.find(c => c.id === el.dataset.id));
  if (a === 'open-theme') return openPack('__theme');
  if (a === 'open-gold') return openPack(el.dataset.set, false, 1, { gold: true });
  if (a === 'again-gold') { ov.classList.remove('recap-mode'); return openPack(opening.setId, false, 1, { gold: true }); }
  if (a === 'claim') {
    el.disabled = true;
    try {
      const r = await api('/api/missions/claim', { key: el.dataset.key });
      toast(`🎉 ${rewardText(r.reward)}`);
      setBalance('pokepieces', r.pokepieces); syncFree(r);
      state.me.goldPacks = r.goldPacks;
      viewMissions();
    } catch (err) { toast(err.message, true); el.disabled = false; }
    return;
  }
  if (a === 'wish-toggle') {
    const on = !state.myWish?.has(el.dataset.id);
    try {
      const r = await api('/api/wishlist', { cardId: el.dataset.id, on });
      state.myWish = new Set(r.wishlist);
      el.textContent = on ? '💔 Retirer de ma wishlist' : '❤️ Ajouter à ma wishlist';
      toast(on ? '❤️ Ajoutée à ta wishlist' : 'Retirée de ta wishlist');
      refreshMissions();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'lock-toggle') {
    const id = el.dataset.id, on = !state.myLocks?.has(id);
    try {
      const r = await api('/api/locks', { cardId: id, on });
      state.myLocks = new Set(r.locks);
      el.textContent = lockLabel(id);
      toast(on ? '🔒 Verrouillée : elle ne sera ni revendue ni échangée' : '🔓 Cadenas retiré');
      const c = !state.collUser && state.binderCards?.find(x => x.id === id);
      if (c) { c.locked = on; if (route() === 'classeur') drawBinder(); }
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'who-has') {
    const box = $('#who-has');
    box.innerHTML = '<p class="small">Recherche…</p>';
    const owners = await api(`/api/card/owners?id=${encodeURIComponent(el.dataset.id)}`).catch(() => []);
    box.innerHTML = owners.length ? `<div class="who">${owners.map(o => `<div class="who-row">${avatarHTML(o)}
        <a class="plink" href="#/profil/${o.id}" data-action="close-zoom">${esc(o.name)}</a><span>×${o.qty}${o.qty > 1 ? ' · double' : ''}</span>
        <a class="chip" href="#/echange/${o.id}" data-action="close-zoom">⇄ Échanger</a></div>`).join('')}</div>`
      : '<p class="small">Personne d\'autre ne l\'a pour l\'instant.</p>';
    return;
  }
  if (a === 'view-collection') { state.collUser = { id: Number(el.dataset.user), name: el.dataset.name }; if (state.collUser.id === state.me.id) state.collUser = null; state.binderSet = null; location.hash = '#/classeur'; if (route() === 'classeur') viewBinder(); return; }
  if (a === 'my-collection') { state.collUser = null; state.binderSet = null; return viewBinder(); }
  if (a === 'copy-link') { navigator.clipboard?.writeText(location.href).then(() => toast('Lien copié')); return; }
  if (a === 'zoom-profile') return showZoom(state.profileCards.find(c => c.id === el.dataset.id));
  if (a === 'showcase-toggle') {
    const on = !state.myShowcase?.includes(el.dataset.id);
    try {
      const r = await api('/api/showcase', { cardId: el.dataset.id, on });
      state.myShowcase = r.showcase;
      el.textContent = on ? '✕ Retirer de ma vitrine' : '⭐ Mettre dans ma vitrine';
      toast(on ? '⭐ Ajoutée à ta vitrine' : 'Retirée de ta vitrine');
      if (route().startsWith('profil/')) render();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'tb-add' || a === 'tb-remove') {
    const tb = state.tb, k = el.dataset.k;
    if (a === 'tb-add') { if (tb[k].length >= 20) return toast('20 cartes maximum de chaque côté', true); tb[k].push(el.dataset.id); }
    else tb[k].splice(tb[k].indexOf(el.dataset.id), 1);
    drawPool(k); drawPicked(k);
    return;
  }
  if (a === 'trade-send') {
    const tb = state.tb;
    const body = { to: tb.other.id, give: tb.give, want: tb.want, givePP: Math.trunc(Number($('#tb-pp-give').value) || 0),
      wantPP: Math.trunc(Number($('#tb-pp-want').value) || 0), message: $('#tb-msg').value };
    el.disabled = true;
    try { await api('/api/trades', body); toast(`Proposition envoyée à ${tb.other.name} !`); location.hash = '#/echanges'; }
    catch (err) { toast(err.message, true); el.disabled = false; }
    return;
  }
  if (a === 'auction-new') return auctionNew(el.dataset.id);
  if (a === 'auction-bid') return auctionBid(Number(el.dataset.id));
  if (a === 'auction-cancel') {
    if (!await ask({ title: 'Retirer ta vente ?', text: 'La carte revient dans ton classeur.', ok: 'Retirer', danger: true })) return;
    try { await api('/api/auctions/cancel', { id: Number(el.dataset.id) }); toast('Vente retirée, la carte est revenue'); } catch (err) { toast(err.message, true); }
    return viewAuctions();
  }
  if (a === 'zoom-auction') {
    const x = [...state.auctions.open, ...state.auctions.mine, ...state.auctions.recent].find(y => y.id === Number(el.dataset.id));
    return x && showZoom(x.card);
  }
  if (a === 'set-reward') {
    el.disabled = true;
    try {
      const r = await api('/api/set-reward', el.dataset.all ? { all: true } : { setId: el.dataset.set, pct: Number(el.dataset.pct) });
      toast(`🎉 ${rewardText(r.reward)}`);
      setBalance('pokepieces', r.pokepieces); syncFree(r); state.me.goldPacks = r.goldPacks;
      viewExtensions();
    } catch (err) { toast(err.message, true); el.disabled = false; }
    return;
  }
  if (a === 'event-end') {
    if (!await ask({ title: 'Arrêter cet événement ?', ok: 'Arrêter', danger: true })) return;
    try { await api('/api/admin/events/end', { id: Number(el.dataset.id) }); toast('Événement arrêté'); } catch (err) { toast(err.message, true); }
    return loadAdminEvents();
  }
  if (a === 'trade-act') {
    const act = el.dataset.act;
    if (act === 'accept') {
      // On reprend le récapitulatif de l'échange affiché dans la liste
      const sides = el.closest('.trade')?.querySelector('.tr-sides')?.cloneNode(true);
      const labels = sides?.querySelectorAll(':scope > div > small');
      if (labels?.length === 2) { labels[0].textContent = 'Tu reçois'; labels[1].textContent = 'Tu donnes'; }
      const ok = await ask({ title: 'Accepter cet échange ?', text: 'Les cartes et Poképièces seront échangées tout de suite.',
        html: sides ? `<div class="ask-trade">${sides.outerHTML}</div>` : '', ok: 'Accepter', emoji: '🤝' });
      if (!ok) return;
    }
    try {
      await api('/api/trades/action', { id: Number(el.dataset.id), action: act });
      toast({ accept: '✅ Échange réussi !', refuse: 'Échange refusé', cancel: 'Échange annulé' }[act]);
      if (act === 'accept') { const me = await api('/api/me'); state.me.tradesPending = me.tradesPending; setBalance('pokepieces', me.pokepieces); state.sets = []; }
      viewTrades();
    } catch (err) { toast(err.message, true); viewTrades(); }
    return;
  }
  if (a === 'binder-open') { state.binderSet = el.dataset.set || null; state.filter = 'all'; state.binderSearch = ''; state.binderCls = ''; window.scrollTo(0, 0); return viewBinder(); }
  if (a === 'ext-show') { state.ext.show = el.dataset.k; return viewExtensions(); }
  if (a === 'ext-sort') { state.ext.sort = el.dataset.k; return viewExtensions(); }
  if (a === 'zoom-feed') return showZoom(state.feed[Number(el.dataset.i)]);
  if (a === 'zoom-hunt') return state.hunt?.card && showZoom(state.hunt.card);
  if (a === 'zoom') return showZoom(state.binderCards.find(c => c.id === el.dataset.id));
  if (a === 'binder-set') { state.binderSet = el.dataset.set; return viewBinder(); }
  if (a === 'filter') { state.filter = el.dataset.filter; return drawBinder(); }
  if (a === 'binder-sort') { state.binderSort = el.dataset.k; return drawBinder(); }
  if (a === 'sell') return recycleDialog();
  if (a === 'game') {
    state.game = el.dataset.k;
    document.querySelectorAll('.mg-tile').forEach(t => t.classList.toggle('on', t.dataset.k === state.game));
    stage().innerHTML = '<p class="small mg-load">Chargement…</p>';
    return ({ quiz: gameQuiz, duel: gameDuel, memory: gameMemory, bourse: gameBourse })[state.game]();
  }
  if (a === 'daily') {
    try {
      const r = await api('/api/daily', {});
      state.me.nextDailyPoke = r.nextDailyPoke;
      setBalance('pokepieces', r.pokepieces);
      toast(`+${fmt(r.gained)} Poképièces !`);
      renderDaily();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (a === 'convert-max') {
    const input = $('#convert-amount');
    if (state.me.coins == null) return;
    const n = Math.min(state.me.coins, state.me.convertLeft ?? Infinity); // sans dépasser la limite des 24 h
    input.value = n - (n % state.convert.rate);
    return refreshConvert();
  }
  if (a === 'logout') {
    if (!await ask({ title: 'Se déconnecter ?', ok: 'Se déconnecter', danger: true })) return;
    await api('/auth/logout', {});
    events?.close();
    state.me = null;
    render();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!zoom.hidden) zoom.hidden = true; else if (!ov.hidden) closeOpening(); }
  if ((e.key === ' ' || e.key === 'Enter') && e.isTrusted && !ov.hidden && opening) {
    e.preventDefault();
    if ($('.pack', ov)) tear(); else if ($('.flip', ov)) flip();
  }
});

function badgePreview(f) {
  const color = f.color.value;
  f.querySelectorAll('.swatch').forEach(b => b.classList.toggle('on', b.dataset.color === color));
  f.querySelector('.badge-preview').innerHTML = badgeHTML(f.badge.value || 'APERÇU', color, true);
}
document.addEventListener('input', e => {
  const f = e.target.closest('form[data-form="badge"]');
  if (f && (e.target.name === 'color' || e.target.name === 'badge')) badgePreview(f);
  const pf = e.target.closest('form[data-form="profile"]');
  if (pf && e.target.name === 'bio') pf.querySelector('.bio-count').textContent = `${e.target.value.length}/160`;
});

async function adminBadge(userId, badge, note, color) {
  if (badge && !note) note = '';
  try {
    await api('/api/admin/badge', { userId, badge, note, color });
    toast(badge ? `🏷️ Étiquette « ${badge} » posée` : 'Étiquette retirée');
    loadAdminUsers();
  } catch (err) { toast(err.message, true); }
}

document.addEventListener('submit', async e => {
  if (e.target.dataset.form === 'badge') {
    e.preventDefault();
    const f = e.target;
    return adminBadge(Number(f.dataset.user), f.badge.value, f.note.value, f.color.value);
  }
  if (e.target.dataset.form === 'profile') {
    e.preventDefault();
    const f = e.target;
    try {
      await api('/api/profile/custom', { bio: f.bio.value, color: f.pcolor.value, banner: f.banner.value, type: f.ptype.value, dm: f.dm.checked });
      toast('🎨 Profil mis à jour');
      viewProfile(state.me.id);
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (e.target.dataset.form === 'event') {
    e.preventDefault();
    const f = e.target;
    const kind = f.kind.options[f.kind.selectedIndex].text, where = f.set.options[f.set.selectedIndex].text;
    if (!await ask({ title: 'Lancer cet événement ?', text: `${kind} · ${where} · ${f.hours.options[f.hours.selectedIndex].text}${f.announce.checked ? ' · annoncé sur Discord' : ''}`, ok: 'Lancer', emoji: '🎉' })) return;
    try {
      const ev = await api('/api/admin/events', { kind: f.kind.value, setId: f.set.value, hours: Number(f.hours.value), announce: f.announce.checked });
      toast(`🎉 ${ev.label} lancé${ev.setName ? ` sur ${ev.setName}` : ''}`);
      state.sets = [];
    } catch (err) { toast(err.message, true); }
    return loadAdminEvents();
  }
  if (e.target.dataset.form === 'give') {
    e.preventDefault();
    const f = e.target;
    await adminGive(Number(f.dataset.user), Math.trunc(Number(f.pp.value) || 0), Math.trunc(Number(f.free.value) || 0), f.reason.value);
    return;
  }
  if (e.target.dataset.form !== 'convert') return;
  e.preventDefault();
  const input = $('#convert-amount');
  const btn = $('#convert-go');
  btn.disabled = true;
  try {
    const r = await api('/api/convert', { amount: Math.floor(Number(input.value)) });
    setBalance('coins', r.coins);
    setBalance('pokepieces', r.pokepieces);
    if (r.convertLeft !== undefined) state.me.convertLeft = r.convertLeft;
    toast(`${fmt(r.spent)} CasinoCoins → +${fmt(r.gained)} Poképièces`);
    input.value = '';
  } catch (err) { toast(err.message, true); }
  refreshConvert();
});

window.addEventListener('hashchange', render);

// Les CasinoCoins bougent au casino sur Discord : on relit le solde régulièrement
async function refreshCasino() {
  if (!state.me || document.hidden) return;
  try {
    const me = await api('/api/me');
    syncFree(me);
    const was = state.me.themeAvailable;
    for (const k of ['pity', 'goldPacks', 'themeAvailable', 'nextDailyPoke', 'pocketPacks', 'setPacks', 'convertLeft']) if (me[k] !== undefined) state.me[k] = me[k];
    if (me.pocketGift && !state.me.pocketGift) { state.me.pocketGift = me.pocketGift; showPocketGift(); }
    if (me.setGift && !state.me.setGift) { state.me.setGift = me.setGift; showSetGift(); }
    if (was !== state.me.themeAvailable && state.theme) api('/api/theme').then(t => { state.theme = t; renderTheme(); }).catch(() => {});
    renderGold(); renderPocket(); refreshConvert();
    if (me.coins !== state.me.coins) {
      const diff = (me.coins ?? 0) - (state.me.coins ?? 0);
      if (state.me.coins != null && me.coins != null && diff > 0) toast(`+${fmt(diff)} CasinoCoins`);
      setBalance('coins', me.coins);
    }
  } catch { /* hors ligne : on réessaiera */ }
}
setInterval(refreshCasino, 20_000);
document.addEventListener('visibilitychange', refreshCasino);

// ---------- Démarrage ----------
(async () => {
  state.config = await api('/api/config').catch(() => ({}));
  try {
    state.me = await api('/api/me');
    state.shown = { coins: state.me.coins, pokepieces: state.me.pokepieces };
    syncFree(state.me);
    loadMyShowcase();
    loadMyWish();
    loadMyLocks();
    refreshMissions();
    if (location.search) history.replaceState(null, '', '/' + location.hash);
    listen();
  } catch { state.me = null; }
  render();
  if (state.me?.pocketGift) showPocketGift();
  else if (state.me?.setGift) showSetGift();
})();
