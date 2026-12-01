import 'dotenv/config';
import {
  ActionRowBuilder,
  ActivityType,
  ApplicationIntegrationType,
  Client,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  ModalBuilder,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle
} from 'discord.js';
import { Worker } from 'node:worker_threads';
import { extname } from 'node:path';
import { TextDecoder } from 'node:util';

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const CLIENT_ID = process.env.CLIENT_ID?.trim();
const GUILD_ID = process.env.GUILD_ID?.trim() || '';
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const INPUT_CODE_MAX_LENGTH = 4000;
const MAX_PROCESSING_MS = 240000;
const OUTPUT_FILE_NAME = 'tdev_obfuscator.txt';
const MODAL_CUSTOM_ID = 'thodev_obfuscator_input_modal';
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
  '**Obfuscator Usage:**',
  '• `/obfuscator file`: Upload a `.lua`, `.luau` or `.txt` file (maximum 20 MiB).',
  '• `/obfuscator input-code`: Open a form to enter Lua or Luau code (maximum 4,000 characters).',
].join('\n');

const guildCommandSettings = command => {
  if (GUILD_ID) return command;
  return command
    .setContexts(InteractionContextType.Guild)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
};

const commands = [
  guildCommandSettings(
    new SlashCommandBuilder()
      .setName('obfuscator')
      .setDescription('Obfuscate Lua or Luau source code.')
      .addSubcommand(subcommand =>
        subcommand
          .setName('file')
          .setDescription('Upload a Lua or Luau source file.')
          .addAttachmentOption(option =>
            option
              .setName('file')
              .setDescription('Upload a .lua, .luau or .txt file, maximum 20 MiB.')
              .setRequired(true)
              .setFileTypes('.lua', '.luau', '.txt')
          )
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('input-code')
          .setDescription('Open a form to enter Lua or Luau code.')
      )
  ),
  guildCommandSettings(
    new SlashCommandBuilder()
      .setName('help')
      .setDescription('View supported scripting languages and bot commands.')
  )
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

  if (GUILD_ID) {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: [] });
  }

  await rest.put(route, {
    body: commands.map(command => command.toJSON())
  });

  console.log(GUILD_ID
    ? 'Đã đồng bộ slash commands cho máy chủ thử nghiệm.'
    : 'Đã đồng bộ slash commands toàn ứng dụng, chỉ trong server.');
}

function createInputModal() {
  const sourceInput = new TextInputBuilder()
    .setCustomId('source')
    .setLabel('Lua / Luau source code')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('print("hello")')
    .setMinLength(1)
    .setMaxLength(INPUT_CODE_MAX_LENGTH)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(MODAL_CUSTOM_ID)
    .setTitle('Input Code')
    .addComponents(
      new ActionRowBuilder().addComponents(sourceInput)
    );
}

function formatBytes(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
}

async function readResponseLimited(response, maxBytes) {
  if (!response.body) {
    throw new Error('Không thể đọc nội dung tệp từ Discord.');
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;

      total += result.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Tệp vượt quá giới hạn 20 MiB.');
      }

      chunks.push(Buffer.from(result.value));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }

  return Buffer.concat(chunks, total);
}

async function downloadSource(attachment, allowedBytes) {
  const url = new URL(attachment.url);

  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error('Nguồn tệp không hợp lệ.');
  }

  if (attachment.size > allowedBytes) {
    throw new Error('Tệp vượt quá giới hạn cho phép: ' + formatBytes(allowedBytes) + '.');
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(60000),
    redirect: 'error'
  });

  if (!response.ok) {
    throw new Error('Không tải được tệp đính kèm từ Discord. Hãy thử gửi lại.');
  }

  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > allowedBytes) {
    throw new Error('Tệp vượt quá giới hạn cho phép: ' + formatBytes(allowedBytes) + '.');
  }

  const buffer = await readResponseLimited(response, allowedBytes);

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

function runObfuscator(source, language = 'auto') {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./obfuscate-worker.js', import.meta.url), {
      workerData: { source, language }, 
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 48,
        stackSizeMb: 8
      }
    });

    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      reject(new Error('Quá thời gian xử lý. Hãy thử source nhỏ hơn.'));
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
        finish(new Error('Worker xử lý đã dừng bất thường. Tệp có thể vượt quá bộ nhớ khả dụng.'));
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

async function processObfuscation(interaction, loadSource, language = 'auto') {
  if (isProcessing) {
    await interaction.reply({
      content: 'The obfuscator is currently processing another request. Please try again shortly.'
    });
    return;
  }

  isProcessing = true;
  let replied = false;

  try {
    await interaction.reply({
      content: 'Wait for obfuscator,...'
    });
    replied = true;

    const source = await loadSource();
    const obfuscationStartedAt = process.hrtime.bigint();
    const output = await runObfuscator(source, language);
    const elapsedMs = Number(process.hrtime.bigint() - obfuscationStartedAt) / 1000000;
    const outputBuffer = Buffer.from(output, 'utf8');
    const responseLimit = Math.min(
      MAX_SOURCE_BYTES,
      Number(interaction.attachmentSizeLimit) || MAX_SOURCE_BYTES
    );

    if (outputBuffer.byteLength > responseLimit) {
      throw new Error('Output exceeds the current Discord attachment limit of ' + formatBytes(responseLimit) + '.');
    }

    await interaction.editReply({
      content: '',
      files: [{
        attachment: outputBuffer,
        name: OUTPUT_FILE_NAME
      }]
    });

    const durationText = elapsedMs >= 1000
      ? (elapsedMs / 1000).toFixed(2) + 's'
      : Math.max(1, Math.round(elapsedMs)) + 'ms';
    await interaction.followUp({
      content: '*Complete in ' + durationText + '*'
    }).catch(error => console.error('Completion time message error:', error));
  } catch (error) {
    const message = formatError(error);
    console.error('Obfuscator error:', message);

    const reply = {
      content: 'Obfuscation failed: ' + message,
      files: []
    };

    if (replied) {
      await interaction.editReply(reply).catch(() => {});
    } else {
      await interaction.reply(reply).catch(() => {});
    }
  } finally {
    isProcessing = false;
  }
}

client.once(Events.ClientReady, readyClient => {
  readyClient.user.setPresence({
    activities: [{
      name: '/help | /obfuscator',
      type: ActivityType.Playing
    }],
    status: 'online'
  });

  console.log('Thodev Bot đã đăng nhập: ' + readyClient.user.tag);
  console.log('Bot status: /help | /obfuscator');
});

client.on(Events.Error, error => {
  console.error('Discord client error:', error);
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isModalSubmit() && interaction.customId === MODAL_CUSTOM_ID) {
      if (!interaction.inGuild()) return;

      const source = interaction.fields.getTextInputValue('source');
      if (!source.trim()) {
        await interaction.reply({ content: 'Source code is empty.' });
        return;
      }

      await processObfuscation(interaction, async () => source);
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) return;

    if (interaction.commandName === 'help') {
      await interaction.reply({ content: HELP_TEXT });
      return;
    }

    if (interaction.commandName !== 'obfuscator') return;

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'input-code') {
      await interaction.showModal(createInputModal());
      return;
    }

    if (subcommand === 'file') {
      const attachment = interaction.options.getAttachment('file', true);
      const extension = extname(attachment.name || '').toLowerCase();

      if (!['.lua', '.luau', '.txt'].includes(extension)) {
        await interaction.reply({
          content: 'Only .lua, .luau and .txt files are supported.'
        });
        return;
      }

      const discordLimit = Number(interaction.attachmentSizeLimit) || MAX_SOURCE_BYTES;
      const allowedBytes = Math.min(MAX_SOURCE_BYTES, discordLimit);

      if (attachment.size > allowedBytes) {
        await interaction.reply({
          content: 'File exceeds the allowed upload limit of ' + formatBytes(allowedBytes) + '.'
        });
        return;
      }

      await processObfuscation(
        interaction,
        () => downloadSource(attachment, allowedBytes),
        extension === '.luau' ? 'luau' : 'auto'
      );
    }
  } catch (error) {
    console.error('Interaction error:', error);
    const message = 'Request failed: ' + formatError(error);

    if (interaction.isRepliable()) {
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({ content: message, files: [] }).catch(() => {});
      } else {
        await interaction.reply({ content: message }).catch(() => {});
      }
    }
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
