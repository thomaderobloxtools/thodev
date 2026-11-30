import 'dotenv/config';
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder
} from 'discord.js';
import { Worker } from 'node:worker_threads';
import { basename, extname } from 'node:path';
import { TextDecoder } from 'node:util';

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const CLIENT_ID = process.env.CLIENT_ID?.trim();
const GUILD_ID = process.env.GUILD_ID?.trim() || '';
const MAX_SOURCE_BYTES = 6 * 1024 * 1024;
const MAX_PROCESSING_MS = 180000;
const ALLOWED_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

const HELP_TEXT = [
  '**Scripting Language Support:**',
  '• Roblox',
  '• Luau',
  '• LuaJIT',
  '• Lua 5.5 (Beta)',
  '• Lua 5.4',
  '• Lua 5.3',
  '• Lua 5.2',
  '• Lua 5.1',
  '',
  '**Obfuscate File Support:**',
  '• Upload file: `.lua`, `.txt`',
  '• Text input: Not supported',
  '• Maximum source size: `6 MiB`'
].join('\n');

const commands = [
  new SlashCommandBuilder()
    .setName('obfuscator')
    .setDescription('Obfuscate an uploaded Lua or Luau source file.')
    .addAttachmentOption(option =>
      option
        .setName('file')
        .setDescription('Upload a .lua or .txt file. Maximum source size: 6 MiB.')
        .setRequired(true)
        .setFileTypes('.lua', '.txt')
    ),
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('View supported scripting languages and file formats.')
];

if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('Thiếu DISCORD_TOKEN hoặc CLIENT_ID trong biến môi trường.');
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

let isProcessing = false;

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const route = GUILD_ID
    ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
    : Routes.applicationCommands(CLIENT_ID);

  await rest.put(route, {
    body: commands.map(command => command.toJSON())
  });

  console.log(GUILD_ID
    ? 'Đã đồng bộ slash commands cho máy chủ thử nghiệm.'
    : 'Đã đồng bộ slash commands toàn ứng dụng.');
}

function makeOutputName(originalName) {
  const stem = basename(originalName, extname(originalName))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 50) || 'script';

  return stem + '_obfuscated.lua';
}

async function downloadSource(attachment) {
  const url = new URL(attachment.url);

  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error('Nguồn tệp không hợp lệ.');
  }

  if (attachment.size > MAX_SOURCE_BYTES) {
    throw new Error('Tệp vượt quá giới hạn 6 MiB của Tdev VM trên hosting hiện tại.');
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    redirect: 'error'
  });

  if (!response.ok) {
    throw new Error('Không tải được tệp đính kèm từ Discord. Hãy thử gửi lại.');
  }

  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_SOURCE_BYTES) {
    throw new Error('Tệp vượt quá giới hạn 6 MiB của Tdev VM trên hosting hiện tại.');
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > MAX_SOURCE_BYTES) {
    throw new Error('Tệp vượt quá giới hạn 6 MiB của Tdev VM trên hosting hiện tại.');
  }

  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error('Tệp phải là văn bản UTF-8 hợp lệ (.lua hoặc .txt).');
  }

  if (!source.trim()) {
    throw new Error('Tệp đang trống.');
  }

  return source;
}

function runObfuscator(source) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./obfuscate-worker.js', import.meta.url), {
      workerData: { source },
      resourceLimits: {
        maxOldGenerationSizeMb: 192,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 8
      }
    });

    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      reject(new Error('Quá thời gian xử lý. Hãy thử tệp nhỏ hơn.'));
    }, MAX_PROCESSING_MS);

    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(output);
    };

    worker.once('message', result => {
      if (result && result.ok && typeof result.output === 'string') {
        finish(null, result.output);
        return;
      }

      const error = new Error(result && result.message ? result.message : 'Lỗi obfuscate.');
      error.name = result && result.name ? result.name : 'Error';
      if (result && Number.isInteger(result.line)) error.line = result.line;
      if (result && Number.isInteger(result.column)) error.column = result.column;
      finish(error);
    });

    worker.once('error', error => finish(error));

    worker.once('exit', code => {
      if (!settled && code !== 0) {
        finish(new Error('Worker xử lý đã dừng bất thường.'));
      } else if (!settled) {
        finish(new Error('Worker kết thúc nhưng không trả về output.'));
      }
    });
  });
}

function formatError(error) {
  if (error && error.name === 'LuaToolError') {
    return error.message + ' (line ' + error.line + ', col ' + error.column + ')';
  }

  return error && error.message ? error.message : 'Đã xảy ra lỗi khi obfuscate.';
}

client.once(Events.ClientReady, readyClient => {
  console.log('Thodev Bot đã đăng nhập: ' + readyClient.user.tag);
});

client.on(Events.Error, error => {
  console.error('Discord client error:', error);
});

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'help') {
    await interaction.reply({ content: HELP_TEXT });
    return;
  }

  if (interaction.commandName !== 'obfuscator') return;

  const attachment = interaction.options.getAttachment('file', true);
  const extension = extname(attachment.name || '').toLowerCase();

  if (!['.lua', '.txt'].includes(extension)) {
    await interaction.reply({
      content: 'Chỉ nhận tệp `.lua` hoặc `.txt`.',
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (attachment.size > MAX_SOURCE_BYTES) {
    await interaction.reply({
      content: 'Tệp vượt quá giới hạn 6 MiB của Tdev VM trên hosting hiện tại.',
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (isProcessing) {
    await interaction.reply({
      content: 'Bot đang xử lý một tệp khác. Bạn hãy thử lại sau khi tác vụ hiện tại hoàn tất.',
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  isProcessing = true;
  let deferred = false;

  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    deferred = true;

    const source = await downloadSource(attachment);
    const output = await runObfuscator(source);
    const outputBuffer = Buffer.from(output, 'utf8');
    const responseLimit = Number(interaction.attachmentSizeLimit) || (20 * 1024 * 1024);
    if (outputBuffer.byteLength > responseLimit) {
      throw new Error('Output vượt quá giới hạn tệp Discord hiện tại của bạn. Hãy thử source nhỏ hơn.');
    }

    await interaction.editReply({
      content: 'Hoàn tất obfuscate bằng Tdev VM 2.0.0.',
      files: [{
        attachment: outputBuffer,
        name: makeOutputName(attachment.name)
      }]
    });
  } catch (error) {
    const message = formatError(error);
    console.error('Obfuscator error:', message);

    const reply = {
      content: 'Không thể hoàn tất obfuscate: ' + message,
      files: []
    };

    if (deferred) {
      await interaction.editReply(reply).catch(() => {});
    } else {
      await interaction.reply({
        content: reply.content,
        flags: MessageFlags.Ephemeral
      }).catch(() => {});
    }
  } finally {
    isProcessing = false;
  }
});

process.on('unhandledRejection', error => {
  console.error('Unhandled promise rejection:', error);
});

async function start() {
  await registerCommands();
  await client.login(DISCORD_TOKEN);
}

start().catch(error => {
  console.error('Không thể khởi động bot:', error);
  process.exit(1);
});
