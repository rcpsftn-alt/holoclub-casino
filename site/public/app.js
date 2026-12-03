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
function cardHTML(c, { missing = false, qty = 0, isNew = false, low = false, dim = false } = {}) {
  if (missing && !c.image) return `<div class="card missing"><span class="num">${esc(c.number)}</span></div>`;
  const inner = c.image && !c.noImage
    ? `<img src="${esc(c.image)}/${low ? 'low' : 'high'}.webp" alt="${esc(c.name)}" loading="lazy" decoding="async" draggable="false" data-name="${esc(c.name)}" data-num="${esc(c.number)}" data-rarity="${esc(c.rarity)}">`
    : placeholder(c);
  return `<div class="card tier-${c.tier}${dim || missing ? ' dim' : ''}">${inner}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}${isNew ? '<span class="new-badge">NEW</span>' : ''}</div>`;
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
    img.outerHTML = placeholder({ name: img.dataset.name, number: img.dataset.num, rarity: img.dataset.rarity });
  }
}, true);

// ---------- Rendu ----------
const ICONS = {
  shop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M5 8h14M10 3l-1 5M14 3l1 5"/></svg>',
  binder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>',
  board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>',
};
const LOGO = '<svg class="logo-mark" viewBox="0 0 64 64"><use href="#mark"/></svg>';
const DEFS = `<svg width="0" height="0" style="position:absolute"><defs>
  <linearGradient id="holoStroke" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cf7ff"/><stop offset=".5" stop-color="#b98cff"/><stop offset="1" stop-color="#ff8fd0"/></linearGradient>
  <symbol id="mark" viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="url(#holoStroke)" stroke-width="5"/><path d="M12 32h40" stroke="url(#holoStroke)" stroke-width="5"/><circle cx="32" cy="32" r="6" fill="#0b0d1a" stroke="url(#holoStroke)" stroke-width="4"/></symbol>
</defs></svg>`;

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
        <button class="avatar-btn" data-action="logout" title="Se déconnecter">${avatarHTML(state.me)}</button>
      </div>
    </header>
    <nav class="tabbar">
      ${[['boutique', 'Boutique', 'shop'], ['classeur', 'Classeur', 'binder'], ['classement', 'Classement', 'board'],
        ...(state.me.isAdmin ? [['admin', 'Admin', 'admin']] : [])]
        .map(([k, l, i]) => `<a href="#/${k}" class="tab ${r === k ? 'active' : ''}" style="text-decoration:none">${ICONS[i]}${l}</a>`).join('')}
    </nav>
    <main id="view"></main>`;
  setBalance('coins', state.me.coins);
  setBalance('pokepieces', state.me.pokepieces);
  ({ boutique: viewShop, classeur: viewBinder, classement: viewBoard, ...(state.me.isAdmin ? { admin: viewAdmin } : {}) }[r] || viewShop)();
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
    <div id="free"></div><div id="daily"></div><div id="convert"></div>
    <div class="shop-tools">
      <input id="shop-search" type="search" placeholder="Chercher une extension…" value="${esc(state.shopSearch)}" aria-label="Chercher une extension">
      <div id="series" class="chips"></div>
    </div>
    <div id="sets" class="sets"></div>
    <h2>Dernières belles cartes</h2><div id="feed" class="feed"></div>`;
  const [{ sets, convert, dailyPoke }, feed] = await Promise.all([api('/api/sets'), api('/api/feed')]);
  state.feed = feed;
  Object.assign(state, { sets, convert, dailyPoke });
  state.shopSerie ||= sets[0]?.serie || 'all';
  renderFree();
  renderDaily();
  renderConvert();
  renderSeries();
  renderSets();
  $('#shop-search').addEventListener('input', e => { state.shopSearch = e.target.value; renderSeries(); renderSets(); });
  $('#feed').innerHTML = feed.length
    ? feed.map((c, i) => `<button class="feed-item" data-action="zoom-feed" data-i="${i}">${cardHTML(c, { low: true })}<b>${esc(c.name)}</b>par ${esc(c.by)}</button>`).join('')
    : '<p class="empty">Personne n\'a encore tiré de grosse carte. À toi de jouer !</p>';
}

// Bouton d'achat : gratuit tant qu'il reste des boosters gratuits, sinon en Poképièces
function buyButton(s) {
  if (state.me.freePacks > 0) {
    return `<button class="btn btn-gold" data-action="open" data-set="${esc(s.id)}" data-free="1">
      Booster gratuit<small>🎁 ${state.me.freePacks} restant${state.me.freePacks > 1 ? 's' : ''}</small></button>`;
  }
  return `<button class="btn btn-holo" data-action="open" data-set="${esc(s.id)}" data-price="${s.pack.price}">
    Ouvrir un booster<small>${coinIcon('pokepieces')}${fmt(s.pack.price)}</small></button>`;
}

// Bouton x10 : utilise d'abord les boosters gratuits, le reste est payé
function buy10Button(s) {
  const free = Math.min(state.me.freePacks || 0, 10);
  const toPay = (10 - free) * s.pack.price;
  return `<button class="btn btn-x10 ${toPay === 0 ? 'btn-gold' : ''}" data-action="open10" data-set="${esc(s.id)}" data-price="${toPay}"
    title="Ouvrir 10 boosters${free ? ` (dont ${free} gratuit${free > 1 ? 's' : ''})` : ''}">x10<small>${toPay === 0 ? '🎁' : `${coinIcon('pokepieces')}${fmt(toPay)}`}</small></button>`;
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
  if (before !== d.freePacks) renderSets();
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
      <span>${n >= max ? 'Stock plein, ouvre-les !' : `+1 dans ${mm}:${ss}`} · 1 toutes les 10 min</span></div>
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
    if (state.me.freePacks !== was && !document.querySelector('#shop-search:focus')) renderSets();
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
  el.innerHTML = seriesList().map(([id, name]) =>
    `<button class="chip ${id === state.shopSerie ? 'active' : ''}" data-action="serie" data-serie="${esc(id)}">${esc(name)}</button>`).join('');
}

function renderSets() {
  const el = $('#sets');
  if (!el) return;
  const q = state.shopSearch.trim().toLowerCase();
  const shown = q
    ? state.sets.filter(s => `${s.name} ${s.serieName}`.toLowerCase().includes(q))
    : state.sets.filter(s => s.serie === state.shopSerie);
  el.innerHTML = shown.map(s => `
    <article class="set">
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
          <button class="btn btn-rates" data-action="rates" data-set="${esc(s.id)}" title="Taux de cette extension">%</button>
          <button class="btn btn-cards" data-action="see-cards" data-set="${esc(s.id)}">🔍 Voir les ${fmt(s.total)} cartes</button>
        </div>
      </div>
    </article>`).join('') || '<p class="empty">Aucune extension trouvée.</p>';
  refreshBuyButtons();
}

// Taux d'une extension (fenêtre)
function showRates(setId) {
  const s = state.sets.find(x => x.id === setId);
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
  $('#convert-go').disabled = state.me.coins == null || n < state.convert.min || n > state.me.coins || out < 1;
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
  v.innerHTML = `<h1>Classeur</h1>
    <button class="all-cards" data-action="binder-open" data-set="all">📚 <b>Toutes les cartes</b><span id="all-count"></span><i>→</i></button>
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
  state.summary = await api('/api/collection/summary');
  drawExtensions();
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
      </div>
    </button>`;
  }).join('') || '<p class="empty">Aucune extension ici.</p>';
}

async function viewBinder() {
  if (!state.binderSet) return viewExtensions();
  const v = $('#view');
  if (!state.sets.length) Object.assign(state, await api('/api/sets'));
  const all = state.binderSet === 'all';
  v.innerHTML = `<h1>Classeur</h1>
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
  const data = await api(`/api/collection?set=${encodeURIComponent(state.binderSet)}`);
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
      odds: r[f.odds], qty: r[f.qty], lang: r[f.lang] || undefined, setId: set.id, setName: set.name,
      classLabel: d.classes.label[cls], classOdds: set.rates[cls] || 0, sell: d.classes.sell[cls],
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
  const gain = cards.reduce((s, c) => s + Math.max(0, c.qty - 1) * c.sell, 0);
  const q = norm(state.binderSearch).trim();
  const shown = cards.filter(c => ({ all: true, owned: c.qty > 0, missing: c.qty === 0, doubles: c.qty > 1 }[state.filter])
    && (!q || norm(c.name).includes(q)));
  $('#binder').innerHTML = `
    <div class="binder-head">
      <div class="binder-stats"><b>${fmt(owned)}</b> / ${fmt(cards.length)} cartes · ${fmt(doubles)} double${doubles > 1 ? 's' : ''}</div>
      <button class="btn" data-action="sell" ${gain ? '' : 'disabled'}>Revendre les doubles ${coinIcon('pokepieces', true)}+${fmt(gain)}</button>
    </div>
    <div class="filters chips">${[['all', 'Toutes'], ['owned', 'Possédées'], ['missing', 'Manquantes'], ['doubles', 'Doubles']]
      .map(([k, l]) => `<button class="chip ${state.filter === k ? 'active' : ''}" data-action="filter" data-filter="${k}">${l}</button>`).join('')}</div>
    ${q ? `<p class="small binder-count">${fmt(shown.length)} carte${shown.length > 1 ? 's' : ''} trouvée${shown.length > 1 ? 's' : ''}</p>` : ''}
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
      if (state.binderAll && c.setId !== lastSet) { lastSet = c.setId; html.push(`<h3 class="grid-set">${esc(c.setName)}</h3>`); }
      html.push(`<button data-action="zoom" data-id="${esc(c.id)}">${cardHTML(c, { qty: c.qty, low: true, dim: c.qty === 0 })}</button>`);
    }
    grid.insertAdjacentHTML('beforeend', html.join(''));
  };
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
    <h2>📝 Dons des admins</h2>
    <div id="admin-log" class="admin-log"></div>`;
  $('#admin-search').addEventListener('input', e => { state.admin.search = e.target.value; drawAdminUsers(); });
  await Promise.all([loadAdminUsers(), loadOpens(true), loadAdminLog()]);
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
        <div class="au-name"><b>${esc(u.name)}</b>${u.isAdmin ? ' <span class="cls cls-UR">admin</span>' : ''}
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
    </article>`).join('') || '<p class="empty">Aucun joueur.</p>';
}

async function adminGive(userId, pp, free, reason) {
  const u = state.admin.users.find(x => x.id === userId);
  const parts = [pp ? `${pp > 0 ? '+' : ''}${fmt(pp)} Poképièces` : '', free ? `${free > 0 ? '+' : ''}${free} booster(s) gratuit(s)` : ''].filter(Boolean).join(' et ');
  if (!parts) return toast('Indique des Poképièces ou des boosters', true);
  if (!confirm(`Donner ${parts} à ${u?.name} ?`)) return;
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
        <div><b>${esc(o.name)}</b> · ${esc(o.setName)}${o.count > 1 ? ` · <b>x${o.count}</b>` : ''}</div>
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

// ---------- Classement ----------
async function viewBoard() {
  const v = $('#view');
  v.innerHTML = '<h1>Classement</h1><p class="sub">Les plus riches et les meilleurs collectionneurs.</p><div class="boards" id="boards"></div>';
  const { coins, cards } = await api('/api/leaderboard');
  const list = (rows, val) => rows.length ? rows.map((r, i) => `
    <div class="row"><span class="rank">${i + 1}</span>${avatarHTML(r)}<span class="name">${esc(r.name)}</span><span class="val">${val(r)}</span></div>`).join('')
    : '<p class="empty">Personne pour l\'instant.</p>';
  $('#boards').innerHTML = `
    ${coins ? `<section class="board"><h2>💰 Les plus riches du casino</h2>${list(coins, r => `${coinIcon('coins')}${fmt(r.coins)}`)}</section>` : ''}
    <section class="board"><h2>📚 Collectionneurs</h2>${list(cards, r => `${fmt(r.distinct_cards)} cartes`)}</section>`;
}

// ---------- Ouverture d'un booster ----------
const ov = $('#opening');
let opening = null;

async function openPack(setId, free = false, count = 1) {
  const set = state.sets.find(s => s.id === setId);
  const pack = set.pack;
  let result;
  try { result = await api('/api/open', { setId, free, count }); }
  catch (e) { return toast(e.message, true); }
  setBalance('pokepieces', result.pokepieces);
  syncFree(result);
  const multi = count > 1;
  opening = { set, pack, packs: result.packs, cards: multi ? result.packs.flat() : result.cards, i: 0, revealed: false, setId, multi,
              freeUsed: result.freeUsed, paid: result.paid };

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
  setTimeout(() => { pack.classList.remove('shake'); pack.classList.add('torn'); }, 450);
  setTimeout(() => {
    pack.remove();
    if (opening.multi) return showMulti();
    $('.opening-actions', ov).innerHTML = '<button class="btn" data-action="reveal-all">Tout révéler</button>';
    dealCard();
  }, 1250);
}

function dealCard() {
  const c = opening.cards[opening.i];
  opening.revealed = false;
  ov.classList.remove('rare', 'ultra');
  const glow = c.tier === 'X' || c.tier === 'H' ? `glow-${c.tier}` : '';
  $('.opening-stage', ov).innerHTML = `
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
    $('.opening-hint', ov).innerHTML = `${esc(c.name)} · <span class="tier-tag tier-${c.tier}">${TIER[c.tier]}</span>${c.isNew ? ' · <b>Nouvelle !</b>' : ''}`;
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
  recap.innerHTML = opening.cards.map(c => `<div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew })}</div>`).join('');
  $('.opening-stage', ov).after(recap);
  const news = opening.cards.filter(c => c.isNew).length;
  $('.opening-hint', ov).textContent = news ? `${news} nouvelle${news > 1 ? 's' : ''} carte${news > 1 ? 's' : ''} dans ton classeur` : 'Que des doubles cette fois';
  renderAgain();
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
    <div class="multi-head">
      <b>${opening.packs.length} boosters · ${all.length} cartes</b>
      <span>${news} nouvelle${news > 1 ? 's' : ''} carte${news > 1 ? 's' : ''} dans ton classeur${opening.freeUsed ? ` · 🎁 ${opening.freeUsed} gratuit${opening.freeUsed > 1 ? 's' : ''}` : ''}</span>
      <div class="multi-counts">${counts.map(([k, n]) => `<span class="cls cls-${k}">${n} ${esc(all.find(c => c.cls === k).classLabel || k)}</span>`).join('')}</div>
    </div>
    <h3 class="multi-title">✨ Meilleures cartes</h3>
    <div class="multi-best">${[...best.values()].map(({ c, n }) => `
      <div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew, qty: n })}</div>`).join('') || '<p class="empty">Pas de holo cette fois…</p>'}</div>
    <details class="multi-all"><summary>Voir les ${all.length} cartes, booster par booster</summary>
      ${opening.packs.map((p, i) => `<div class="multi-pack"><small>Booster ${i + 1}</small><div class="multi-row">${p.map(c =>
        `<div data-action="zoom-card" data-id="${esc(c.id)}">${cardHTML(c, { isNew: c.isNew })}</div>`).join('')}</div></div>`).join('')}
    </details>`;
  $('.opening-stage', ov).after(recap);
  $('.opening-hint', ov).textContent = '';
  renderAgain();
}

// Boutons sous le récap : rouvrir (x1 ou x10) en utilisant d'abord les boosters gratuits
function renderAgain() {
  const price = opening.pack.price, free = state.me.freePacks || 0;
  const n = opening.multi ? 10 : 1;
  const toPay = Math.max(0, n - free) * price;
  const can = toPay <= state.me.pokepieces;
  const label = toPay === 0 ? `🎁 gratuit${n > 1 ? 's' : ''}` : `${coinIcon('pokepieces', true)}${fmt(toPay)}${free ? ` + 🎁 ${Math.min(free, n)}` : ''}`;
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
    </dl>
    <small>${esc(c.setName || '')} · n°${esc(c.number)}${c.lang === 'en' ? ' · image anglaise' : ''}</small>`;
  zoom.innerHTML = `<div class="zoom-inner">
    <div class="flipcard" data-action="flip-card" title="Touche la carte pour voir ses chances">
      <div class="flip-front">${cardHTML(c)}</div>
      <div class="flip-back">${backInfo}</div>
    </div>
    <div class="zoom-info"><h3>${esc(c.name)}</h3><span class="tier-tag tier-${c.tier}">${esc(c.rarity || TIER[c.tier])}</span>
    <p>${c.setName ? `${esc(c.setName)} · ` : ''}n°${esc(c.number)}${c.qty ? ` · ${c.qty} exemplaire${c.qty > 1 ? 's' : ''}` : c.qty === 0 ? ' · pas encore obtenue' : ''}</p>
    <p class="small">Touche la carte pour voir ses chances au dos</p></div></div>`;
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
zoom.addEventListener('click', e => { if (!e.target.closest('.flipcard, .rates-box')) zoom.hidden = true; });

// ---------- Clics ----------
let sellArmed = false;
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'open') return openPack(el.dataset.set, el.dataset.free === '1');
  if (a === 'tear') return tear();
  if (a === 'flip') return flip();
  if (a === 'reveal-all') return showRecap();
  if (a === 'close-opening') return closeOpening();
  if (a === 'again') { const { setId, multi } = opening; ov.classList.remove('recap-mode'); return openPack(setId, state.me.freePacks > 0, multi ? 10 : 1); }
  if (a === 'open10') return openPack(el.dataset.set, true, 10);
  if (a === 'serie') { state.shopSerie = el.dataset.serie; renderSeries(); return renderSets(); }
  if (a === 'rates') return showRates(el.dataset.set);
  if (a === 'admin-quick') return adminGive(Number(el.dataset.user), Number(el.dataset.pp || 0), Number(el.dataset.free || 0), '');
  if (a === 'admin-filter') { state.admin.user = el.dataset.user ? Number(el.dataset.user) : null; await loadOpens(true); $('#opens-title')?.scrollIntoView({ behavior: 'smooth' }); return; }
  if (a === 'admin-more') return loadOpens(false);
  if (a === 'see-cards') { state.binderSet = el.dataset.set; state.filter = 'all'; state.binderSearch = ''; location.hash = '#/classeur'; return; }
  if (a === 'close-zoom') { zoom.hidden = true; return; }
  if (a === 'flip-card') { el.classList.toggle('flipped'); return; }
  if (a === 'zoom-card') return showZoom(opening.cards.find(c => c.id === el.dataset.id));
  if (a === 'binder-open') { state.binderSet = el.dataset.set || null; state.filter = 'all'; state.binderSearch = ''; window.scrollTo(0, 0); return viewBinder(); }
  if (a === 'ext-show') { state.ext.show = el.dataset.k; return viewExtensions(); }
  if (a === 'ext-sort') { state.ext.sort = el.dataset.k; return viewExtensions(); }
  if (a === 'zoom-feed') return showZoom(state.feed[Number(el.dataset.i)]);
  if (a === 'zoom') return showZoom(state.binderCards.find(c => c.id === el.dataset.id));
  if (a === 'binder-set') { state.binderSet = el.dataset.set; return viewBinder(); }
  if (a === 'filter') { state.filter = el.dataset.filter; return drawBinder(); }
  if (a === 'sell') {
    if (!sellArmed) { sellArmed = true; el.textContent = 'Confirmer la revente ?'; setTimeout(() => { sellArmed = false; }, 3000); return; }
    sellArmed = false;
    try {
      const r = await api('/api/sell-doubles', state.binderSet === 'all' ? {} : { setId: state.binderSet });
      setBalance('pokepieces', r.pokepieces);
      toast(`${r.sold} double${r.sold > 1 ? 's' : ''} revendu${r.sold > 1 ? 's' : ''} : +${fmt(r.gained)} Poképièces`);
      viewBinder();
    } catch (err) { toast(err.message, true); }
    return;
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
    input.value = state.me.coins - (state.me.coins % state.convert.rate);
    return refreshConvert();
  }
  if (a === 'logout') {
    if (!el.dataset.armed) { el.dataset.armed = 1; toast('Touche encore ton avatar pour te déconnecter'); setTimeout(() => delete el.dataset.armed, 3000); return; }
    await api('/auth/logout', {});
    events?.close();
    state.me = null;
    render();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!zoom.hidden) zoom.hidden = true; else if (!ov.hidden) closeOpening(); }
  if ((e.key === ' ' || e.key === 'Enter') && !ov.hidden && opening) {
    e.preventDefault();
    if ($('.pack', ov)) tear(); else if ($('.flip', ov)) flip();
  }
});

document.addEventListener('submit', async e => {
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
    if (location.search) history.replaceState(null, '', '/' + location.hash);
    listen();
  } catch { state.me = null; }
  render();
})();
