// Enregistre les commandes slash auprès de Discord. À lancer une fois (et après chaque modif des commandes).
import fs from 'node:fs';
import { REST, Routes } from 'discord.js';
import { commands } from './commands.js';

for (const f of ['.env', '../.env']) if (fs.existsSync(f)) { process.loadEnvFile(f); break; }
const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID) throw new Error('DISCORD_TOKEN et DISCORD_CLIENT_ID sont requis dans .env');

const rest = new REST().setToken(DISCORD_TOKEN);
// Avec DISCORD_GUILD_ID, les commandes apparaissent tout de suite sur ce serveur
const route = DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
  : Routes.applicationCommands(DISCORD_CLIENT_ID);
await rest.put(route, { body: commands });
console.log(`${commands.length} commandes enregistrées${DISCORD_GUILD_ID ? ' sur le serveur' : ' (globales, jusqu\'à 1 h pour apparaître)'}.`);
