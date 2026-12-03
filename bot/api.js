// Petit client pour l'API du site. Le bot ne stocke aucun coin : tout passe par le site.
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createApi({ siteUrl, secret }) {
  const base = siteUrl.replace(/\/$/, '');
  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${secret}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new ApiError(503, 'Le site HoloClub ne répond pas, réessaie dans un instant.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || `Erreur ${res.status}`);
    return data;
  }
  return {
    // Lecture seule : ne crée pas de compte (pour /solde sur quelqu'un d'autre)
    user: id => call('GET', `/api/bot/user?discordId=${encodeURIComponent(id)}`),
    // profile = { discordId, name, avatar } : le site crée le compte au premier passage
    account: profile => call('POST', '/api/bot/account', profile),
    debit: (profile, amount, reason) => call('POST', '/api/bot/debit', { ...profile, amount, reason }),
    credit: (discordId, amount, reason) => call('POST', '/api/bot/credit', { discordId, amount, reason }),
    daily: profile => call('POST', '/api/bot/daily', profile),
    leaderboard: () => call('GET', '/api/bot/leaderboard'),
  };
}
