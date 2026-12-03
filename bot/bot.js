// HoloClub — bot casino Discord. Les CasinoCoins vivent sur le site : le bot débite la mise, joue, puis crédite le gain.
// Pas besoin d'aller sur le site pour jouer : le compte se crée tout seul à la première commande.
import fs from 'node:fs';
import {
  Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events,
} from 'discord.js';
import { createApi, ApiError } from './api.js';
import * as G from './games.js';

for (const f of ['.env', '../.env']) if (fs.existsSync(f)) { process.loadEnvFile(f); break; }
const { DISCORD_TOKEN, SITE_URL, BOT_SECRET } = process.env;
const MIN_BET = Number(process.env.MIN_BET || 10);
const MAX_BET = Number(process.env.MAX_BET || 5000);
const COOLDOWN_MS = 2500;
if (!DISCORD_TOKEN || !SITE_URL || !BOT_SECRET) throw new Error('DISCORD_TOKEN, SITE_URL et BOT_SECRET sont requis dans .env');

const api = createApi({ siteUrl: SITE_URL, secret: BOT_SECRET });
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const fmt = n => Math.round(n).toLocaleString('fr-FR');
const CC = '🪙'; // CasinoCoins
const PP = '🔴'; // Poképièces
// Ce que le site a besoin de savoir pour créer le compte au premier passage
const profile = user => ({
  discordId: user.id,
  name: user.globalName || user.username,
  avatar: user.displayAvatarURL({ extension: 'png', size: 128 }),
});
const COLOR = { win: 0x3ddc84, lose: 0xff5b6e, neutral: 0x7c83ff, gold: 0xffd25e };

// ---------- Utilitaires ----------
const siteButton = (label = 'Ouvrir HoloClub') => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(SITE_URL).setEmoji('🎴'));

async function replyError(interaction, err) {
  const payload = { content: `❌ ${err instanceof ApiError ? err.message : 'Oups, une erreur est survenue.'}` };
  if (!(err instanceof ApiError)) console.error(err);
  const opts = { ...payload, flags: MessageFlags.Ephemeral };
  if (interaction.deferred || interaction.replied) await interaction.followUp(opts).catch(() => {});
  else await interaction.reply(opts).catch(() => {});
}

const lastPlay = new Map();
function checkBet(interaction) {
  const bet = interaction.options.getInteger('mise');
  if (bet < MIN_BET || bet > MAX_BET) throw new ApiError(400, `La mise doit être entre ${fmt(MIN_BET)} et ${fmt(MAX_BET)} CasinoCoins.`);
  const last = lastPlay.get(interaction.user.id) || 0;
  if (Date.now() - last < COOLDOWN_MS) throw new ApiError(429, 'Doucement ! Attends 2 secondes entre deux parties.');
  lastPlay.set(interaction.user.id, Date.now());
  return bet;
}

// Crédite le gain, avec quelques essais si le site a un raté
async function payout(userId, amount, reason) {
  if (amount <= 0) return null;
  for (let i = 1; ; i++) {
    try { return await api.credit(userId, Math.floor(amount), reason); }
    catch (e) {
      if (i >= 3) { console.error(`GAIN NON VERSÉ : ${userId} ${amount} (${reason})`, e.message); throw e; }
      await new Promise(r => setTimeout(r, 1000 * i));
    }
  }
}

function resultEmbed({ title, lines, bet, win, coins, color }) {
  const net = win - bet;
  return new EmbedBuilder()
    .setColor(color ?? (net > 0 ? COLOR.win : net === 0 ? COLOR.neutral : COLOR.lose))
    .setTitle(title)
    .setDescription(lines.join('\n'))
    .addFields(
      { name: 'Mise', value: `${fmt(bet)} ${CC}`, inline: true },
      { name: net >= 0 ? 'Gain' : 'Perte', value: `${net >= 0 ? '+' : ''}${fmt(net)} ${CC}`, inline: true },
      { name: 'Solde', value: `${fmt(coins)} ${CC}`, inline: true },
    );
}

// ---------- Commandes ----------
const handlers = {
  async solde(i) {
    const target = i.options.getUser('membre') || i.user;
    const u = target.id === i.user.id ? await api.account(profile(i.user)) : await api.user(target.id);
    if (!u.linked) {
      return i.reply({ content: `${target.username} n'a pas encore joué au HoloClub.`, flags: MessageFlags.Ephemeral });
    }
    await i.reply({ embeds: [new EmbedBuilder().setColor(COLOR.gold).setAuthor({ name: u.name, iconURL: target.displayAvatarURL() || undefined })
      .addFields(
        { name: 'CasinoCoins', value: `## ${fmt(u.coins)} ${CC}`, inline: true },
        { name: 'Poképièces', value: `## ${fmt(u.pokepieces)} ${PP}`, inline: true },
      )], components: [siteButton('Ouvrir des boosters')] });
  },

  async daily(i) {
    const r = await api.daily(profile(i.user));
    await i.reply({ embeds: [new EmbedBuilder().setColor(COLOR.gold).setTitle('🎁 Récompense du jour')
      .setDescription(`+**${fmt(r.gained)}** CasinoCoins ! Tu as maintenant **${fmt(r.coins)}** ${CC}\n`
        + `Ton daily en Poképièces t'attend aussi sur le site.`)], components: [siteButton()] });
  },

  async slots(i) {
    const bet = checkBet(i);
    await api.debit(profile(i.user), bet, 'slots');
    const spin = () => [G.randomSymbol(), G.randomSymbol(), G.randomSymbol()].join(' │ ');
    await i.reply({ embeds: [new EmbedBuilder().setColor(COLOR.neutral).setTitle('🎰 Machine à sous').setDescription(`# ${spin()}\nÇa tourne…`)] });
    const r = G.slots();
    for (let k = 0; k < 2; k++) {
      await new Promise(res => setTimeout(res, 600));
      await i.editReply({ embeds: [new EmbedBuilder().setColor(COLOR.neutral).setTitle('🎰 Machine à sous').setDescription(`# ${spin()}\nÇa tourne…`)] });
    }
    await new Promise(res => setTimeout(res, 600));
    const win = bet * r.multiplier;
    const after = (await payout(i.user.id, win, 'slots')) || (await api.user(i.user.id));
    await i.editReply({ embeds: [resultEmbed({
      title: r.label === 'JACKPOT' ? '🎰 JACKPOT !!! 🎉' : '🎰 Machine à sous',
      lines: [`# ${r.reels.join(' │ ')}`, `**${r.label}**${r.multiplier > 1 ? ` · ×${r.multiplier}` : ''}`],
      bet, win, coins: after.coins, color: r.label === 'JACKPOT' ? COLOR.gold : undefined,
    })], components: r.multiplier >= 25 ? [siteButton('Claquer ça en boosters')] : [] });
  },

  async pileouface(i) {
    const bet = checkBet(i);
    const choice = i.options.getString('choix');
    await api.debit(profile(i.user), bet, 'pileouface');
    const r = G.coinflip(choice);
    const win = bet * r.multiplier;
    const after = (await payout(i.user.id, win, 'pileouface')) || (await api.user(i.user.id));
    await i.reply({ embeds: [resultEmbed({
      title: '🪙 Pile ou face',
      lines: [`Tu as choisi **${choice}**… c'est **${r.result}** !`, r.win ? '**Gagné !**' : 'Perdu.'],
      bet, win, coins: after.coins,
    })] });
  },

  async roulette(i) {
    const pari = i.options.getString('pari');
    const numero = i.options.getInteger('numero');
    if (pari === 'numero' && numero === null) throw new ApiError(400, 'Choisis aussi le numéro (option `numero`, de 0 à 36).');
    const bet = checkBet(i);
    await api.debit(profile(i.user), bet, 'roulette');
    const r = G.roulette(pari, numero);
    const win = bet * r.multiplier;
    const after = (await payout(i.user.id, win, 'roulette')) || (await api.user(i.user.id));
    const dot = { rouge: '🔴', noir: '⚫', vert: '🟢' }[r.color];
    await i.reply({ embeds: [resultEmbed({
      title: '🎡 Roulette',
      lines: [`La bille s'arrête sur **${dot} ${r.n}**`, `Ton pari : **${pari === 'numero' ? `le ${numero}` : pari}** · ${r.win ? `**Gagné ×${r.multiplier} !**` : 'Perdu.'}`],
      bet, win, coins: after.coins,
    })] });
  },

  async blackjack(i) {
    if (tables.has(i.user.id)) throw new ApiError(400, 'Tu as déjà une partie de blackjack en cours.');
    const bet = checkBet(i);
    await api.debit(profile(i.user), bet, 'blackjack');
    const g = G.startBlackjack();
    g.bet = bet;
    g.userId = i.user.id;
    if (g.done) return endBlackjack(i, g, 'reply');
    tables.set(i.user.id, g);
    g.timer = setTimeout(() => autoStand(i, g), 120_000);
    const me = await api.user(i.user.id);
    await i.reply({ embeds: [bjEmbed(g)], components: [bjButtons(g, me.coins >= bet)] });
  },

  async booster(i) {
    await i.reply({ content: '🎴 Les boosters s\'ouvrent sur le site avec des Poképièces. Tu peux y convertir tes CasinoCoins.', components: [siteButton('Ouvrir des boosters')], flags: MessageFlags.Ephemeral });
  },

  async classement(i) {
    const { coins } = await api.leaderboard();
    const medal = ['🥇', '🥈', '🥉'];
    const lines = coins.map((u, k) => `${medal[k] || `\`${k + 1}.\``} <@${u.discord_id}> — **${fmt(u.coins)}** ${CC}`);
    await i.reply({ embeds: [new EmbedBuilder().setColor(COLOR.gold).setTitle('💰 Les plus riches').setDescription(lines.join('\n') || 'Personne pour l\'instant.')],
      allowedMentions: { users: [] } });
  },
};

// ---------- Blackjack (boutons) ----------
const tables = new Map(); // userId -> partie

function bjEmbed(g) {
  const hide = !g.done;
  return new EmbedBuilder()
    .setColor(g.done ? (g.multiplier > 1 ? COLOR.win : g.multiplier === 1 ? COLOR.neutral : COLOR.lose) : COLOR.neutral)
    .setTitle('🃏 Blackjack')
    .addFields(
      { name: `Croupier${hide ? '' : ` · ${G.handValue(g.dealer)}`}`, value: G.showHand(g.dealer, hide) },
      { name: `Toi · ${G.handValue(g.player)}`, value: G.showHand(g.player) },
    )
    .setFooter({ text: `Mise : ${fmt(g.bet * (g.doubled ? 2 : 1))} CasinoCoins` });
}

function bjButtons(g, canDouble) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`bj:hit:${g.userId}`).setLabel('Tirer').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`bj:stand:${g.userId}`).setLabel('Rester').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`bj:double:${g.userId}`).setLabel('Doubler').setStyle(ButtonStyle.Success)
      .setDisabled(!canDouble || g.player.length !== 2),
  );
}

async function endBlackjack(i, g, mode = 'update') {
  clearTimeout(g.timer);
  tables.delete(g.userId);
  const stake = g.bet * (g.doubled ? 2 : 1);
  const win = stake * g.multiplier;
  const after = (await payout(g.userId, win, 'blackjack')) || (await api.user(g.userId));
  const embed = bjEmbed(g).setDescription(`**${g.outcome}**`).spliceFields(2, 0,
    { name: 'Résultat', value: `${win - stake >= 0 ? '+' : ''}${fmt(win - stake)} ${CC} · solde ${fmt(after.coins)} ${CC}` });
  const payload = { embeds: [embed], components: [] };
  if (mode === 'reply') await i.reply(payload);
  else if (mode === 'edit') await i.editReply(payload);
  else await i.update(payload);
}

async function autoStand(i, g) {
  if (!tables.has(g.userId)) return;
  G.finishBlackjack(g);
  g.outcome += ' (temps écoulé)';
  await endBlackjack(i, g, 'edit').catch(e => console.error('blackjack timeout', e.message));
}

async function onButton(i) {
  const [kind, action, owner] = i.customId.split(':');
  if (kind !== 'bj') return;
  if (i.user.id !== owner) return i.reply({ content: 'Ce n\'est pas ta partie 😉 Lance la tienne avec `/blackjack`.', flags: MessageFlags.Ephemeral });
  const g = tables.get(owner);
  if (!g) return i.reply({ content: 'Cette partie est terminée.', flags: MessageFlags.Ephemeral });
  if (g.busy) return i.deferUpdate();
  g.busy = true;
  try {
    if (action === 'hit') G.hit(g);
    if (action === 'stand') G.finishBlackjack(g);
    if (action === 'double') {
      await api.debit(profile(i.user), g.bet, 'blackjack double');
      G.doubleDown(g);
    }
    if (g.done) return await endBlackjack(i, g);
    await i.update({ embeds: [bjEmbed(g)], components: [bjButtons(g, false)] });
  } finally { g.busy = false; }
}

// ---------- Démarrage ----------
client.on(Events.InteractionCreate, async i => {
  try {
    if (i.isChatInputCommand() && handlers[i.commandName]) await handlers[i.commandName](i);
    else if (i.isButton()) await onButton(i);
  } catch (err) {
    await replyError(i, err);
  }
});

client.once(Events.ClientReady, c => console.log(`Bot connecté : ${c.user.tag} → ${SITE_URL}`));
client.login(DISCORD_TOKEN);
