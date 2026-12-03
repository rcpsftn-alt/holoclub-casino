// Adresse fixe de HoloClub : l'adresse réelle du site change à chaque redémarrage,
// elle est publiée dans adresse.json par le script d'hébergement. On redirige vers elle.
// callback.html utilise la même logique pour la connexion Discord.
const OWNER = 'rcpsftn-alt', REPO = 'holoclub';

async function currentUrl() {
  // 1. L'API GitHub donne la version la plus fraîche (sans le cache de GitHub Pages)
  try {
    const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/adresse.json?t=${Date.now()}`,
      { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' } });
    if (r.ok) { const d = await r.json(); if (d.url) return d.url; }
  } catch {}
  // 2. Sinon, le fichier publié avec la page
  const r = await fetch(`adresse.json?t=${Date.now()}`, { cache: 'no-store' });
  return (await r.json()).url;
}

async function online(url) {
  // Une réponse (même opaque) = le tunnel répond ; une erreur réseau = site éteint
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 6000);
  try { await fetch(`${url}/api/config?t=${Date.now()}`, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal }); return true; }
  catch { return false; }
}

(async () => {
  const path = window.HOLOCLUB_PATH || '/';
  try {
    const url = (await currentUrl()).replace(/\/$/, '');
    if (!url) throw new Error();
    if (path === '/' && !(await online(url))) throw new Error();
    location.replace(url + path + location.search + location.hash);
  } catch {
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('off').classList.remove('hidden');
    document.getElementById('retry').href = location.href;
  }
})();
