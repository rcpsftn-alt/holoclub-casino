// Bot HoloClub en « vitrine » : il reste connecté à Discord avec une pastille violette (statut « En direct »)
// et le message « 🎴 Ouvre des boosters sur HoloClub ». Aucune commande : le casino, c'est Lecaz.
// Lancé par scripts/heberger-mac.sh quand LECAZ_URL est rempli (sinon c'est bot.js, le casino complet).
import fs from 'node:fs';
import { Client, GatewayIntentBits, ActivityType, Events } from 'discord.js';

for (const f of ['.env', '../.env']) if (fs.existsSync(f)) { process.loadEnvFile(f); break; }
const { DISCORD_TOKEN } = process.env;
if (!DISCORD_TOKEN) throw new Error('DISCORD_TOKEN est requis dans .env');

const STATUS = process.env.HOLOCLUB_STATUS || '🎴 Ouvre des boosters sur HoloClub';
// Discord n'affiche la pastille violette que pour un « stream » avec un lien Twitch ou YouTube
const STREAM_URL = process.env.HOLOCLUB_STREAM_URL || 'https://www.twitch.tv/holoclub';

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

function setStatus() {
  client.user.setPresence({ status: 'online', activities: [{ name: STATUS, type: ActivityType.Streaming, url: STREAM_URL }] });
}

client.once(Events.ClientReady, c => {
  setStatus();
  setInterval(setStatus, 30 * 60_000).unref(); // Discord oublie parfois l'activité après une reconnexion
  console.log(`Bot HoloClub en ligne (vitrine) : ${c.user.tag}`);
});
client.on(Events.ShardResume, () => setStatus());
client.login(DISCORD_TOKEN);
