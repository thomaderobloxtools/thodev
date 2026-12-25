import { startWebApi } from './web-api.js';

startWebApi();

if (process.env.DISCORD_TOKEN && process.env.CLIENT_ID) {
  await import('./index.js');
} else {
  process.stdout.write('Discord bot is disabled because DISCORD_TOKEN or CLIENT_ID is missing.\n');
}
