// Définition des commandes slash (utilisée par deploy-commands.js)
import { SlashCommandBuilder } from 'discord.js';

const mise = o => o.setName('mise').setDescription('Combien de CasinoCoins tu mises').setRequired(true).setMinValue(1);

export const commands = [
  new SlashCommandBuilder().setName('solde').setDescription('Voir tes CasinoCoins et Poképièces')
    .addUserOption(o => o.setName('membre').setDescription('Voir le solde de quelqu\'un d\'autre')),
  new SlashCommandBuilder().setName('daily').setDescription('Récupérer tes CasinoCoins du jour'),
  new SlashCommandBuilder().setName('slots').setDescription('Machine à sous 🎰').addIntegerOption(mise),
  new SlashCommandBuilder().setName('pileouface').setDescription('Pile ou face, gain ×1,95')
    .addIntegerOption(mise)
    .addStringOption(o => o.setName('choix').setDescription('Pile ou face ?').setRequired(true)
      .addChoices({ name: 'Pile', value: 'pile' }, { name: 'Face', value: 'face' })),
  new SlashCommandBuilder().setName('roulette').setDescription('Roulette européenne 🎡')
    .addIntegerOption(mise)
    .addStringOption(o => o.setName('pari').setDescription('Sur quoi tu paries').setRequired(true).addChoices(
      { name: 'Rouge (×2)', value: 'rouge' }, { name: 'Noir (×2)', value: 'noir' },
      { name: 'Pair (×2)', value: 'pair' }, { name: 'Impair (×2)', value: 'impair' },
      { name: '1 à 18 (×2)', value: '1-18' }, { name: '19 à 36 (×2)', value: '19-36' },
      { name: 'Un numéro précis (×36)', value: 'numero' }))
    .addIntegerOption(o => o.setName('numero').setDescription('Le numéro, si tu paries sur un numéro').setMinValue(0).setMaxValue(36)),
  new SlashCommandBuilder().setName('blackjack').setDescription('Blackjack contre le croupier 🃏').addIntegerOption(mise),
  new SlashCommandBuilder().setName('booster').setDescription('Ouvrir des boosters avec tes Poképièces (sur le site)'),
  new SlashCommandBuilder().setName('classement').setDescription('Les plus riches du serveur'),
].map(c => c.toJSON());
