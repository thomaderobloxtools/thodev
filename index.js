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
import { normalizeInputCode } from './input-normalizer.js';
import { extname } from 'node:path';

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const CLIENT_ID = process.env.CLIENT_ID?.trim();
const GUILD_ID = process.env.GUILD_ID?.trim() || '';
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const INPUT_CODE_MAX_LENGTH = 4000;
const MAX_PROCESSING_MS = 180000;
const MEMORY_GUARD_MB = Math.max(0, Math.min(4096, Number.parseInt(process.env.TDEV_MEMORY_GUARD_MB || '440', 10) || 440));
const OUTPUT_FILE_NAME = 'tdev_obfuscator.txt';
const BOT_BUILD = '1.0';
const MODAL_CUSTOM_ID = 'thodev_obfuscate_input_modal';
const ALLOWED_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MAX_CONCURRENT_JOBS = Math.max(1, Math.min(2, Number.parseInt(process.env.TDEV_MAX_CONCURRENT_JOBS || '1', 10) || 1));
const MAX_QUEUED_JOBS = 3;
const PROGRESS_EDIT_INTERVAL_MS = 1200;

const HELP_TEXT = [
  '**Scripting Language Support:**',
  '• Roblox (Luau syntax)',
  '• Luau',
  '• LuaJIT',
  '• Lua 5.5 (Not yet stable)',
  '• Lua 5.4',
  '• Lua 5.3',
  '• Lua 5.2',
  '• Lua 5.1',
  '',
  '**Obfuscator Usage:**',
  '• Use the single `/obfuscate` command and choose exactly one option: `Upload File` or `Input Code`.',
  '• `Upload File`: attach one `.lua`, `.luau` or `.txt` file (maximum 10 MB).',
  '• `Input Code`: opens a Discord form limited to 4,000 characters; use `Upload File` for longer scripts.'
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
      .setName('obfuscate')
      .setDescription('Obfuscate a Lua or Luau script.')
      .addStringOption(option =>
        option
          .setName('option')
          .setDescription('Choose Upload File or Input Code.')
          .setRequired(true)
          .addChoices(
            { name: 'Upload File', value: 'file' },
            { name: 'Input Code', value: 'input' }
          )
      )
      .addAttachmentOption(option =>
        option
          .setName('file')
          .setDescription('Attach a .lua, .luau or .txt file when Upload File is selected.')
          .setRequired(false)
          .setFileTypes('.lua', '.luau', '.txt')
      )
  ),
  guildCommandSettings(
    new SlashCommandBuilder()
      .setName('help')
      .setDescription('View supported scripting languages and commands.')
  )
];

if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('Thiếu DISCORD_TOKEN hoặc CLIENT_ID trong biến môi trường.');
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const jobQueue = [];
let activeJobs = 0;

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

function enqueueJob(task) {
  return new Promise((resolve, reject) => {
    if (jobQueue.length >= MAX_QUEUED_JOBS) {
      reject(new Error('The processing queue is full. Please try again shortly.'));
      return;
    }

    jobQueue.push({ task, resolve, reject });
    pumpQueue();
  });
}

function pumpQueue() {
  while (activeJobs < MAX_CONCURRENT_JOBS && jobQueue.length > 0) {
    const job = jobQueue.shift();
    activeJobs++;

    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        activeJobs--;
        pumpQueue();
      });
  }
}

function makeProgressMessage(percent) {
  const normalized = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const filled = Math.max(0, Math.min(10, Math.round(normalized / 10)));
  const bar = '▓'.repeat(filled) + '░'.repeat(10 - filled);
  return 'Wait Process...\n[' + bar + '] ' + normalized + '%';
}
function formatBytes(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function formatOutputSize(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(2) + ' KB';
  return bytes + ' B';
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
        throw new Error('Tệp vượt quá giới hạn 10 MB.');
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

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !ALLOWED_HOSTS.has(url.hostname)
  ) {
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
  if (buffer.length === 0) throw new Error('Tệp đang trống.');

  return buffer;
}

function runObfuscator(sourceBytes, language, onProgress) {
  return new Promise((resolve, reject) => {
    const transferableBytes = sourceBytes instanceof Uint8Array &&
      sourceBytes.byteOffset === 0 &&
      sourceBytes.byteLength === sourceBytes.buffer.byteLength
      ? sourceBytes
      : Uint8Array.from(sourceBytes);

    const worker = new Worker(new URL('./obfuscate-worker.js', import.meta.url), {
      workerData: {
        sourceBytes: transferableBytes,
        language
      },
      transferList: [transferableBytes.buffer],
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 8
      }
    });

    let settled = false;
    let overLimitSamples = 0;
    const timeout = setTimeout(() => {
      if (settled) return;
      worker.terminate().catch(() => {});
      finish(new Error('Quá thời gian xử lý. Hãy thử source nhỏ hơn.'));
    }, MAX_PROCESSING_MS);
    const memoryGuard = MEMORY_GUARD_MB > 0 ? setInterval(() => {
      if (process.memoryUsage().rss > MEMORY_GUARD_MB * 1024 * 1024) {
        overLimitSamples++;
      } else {
        overLimitSamples = 0;
      }
      if (overLimitSamples >= 2 && !settled) {
        const error = new Error('Tác vụ đã được dừng an toàn vì RAM gần chạm giới hạn hosting. Bot vẫn hoạt động; hãy thử tệp nhỏ hơn hoặc tăng TDEV_MEMORY_GUARD_MB khi hosting có thêm RAM.');
        error.name = 'MemoryGuardError';
        worker.terminate().catch(() => {});
        finish(error);
      }
    }, 500) : null;
    memoryGuard?.unref?.();

    const finish = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (memoryGuard) clearInterval(memoryGuard);
      if (error) reject(error);
      else resolve(output);
    };

    worker.on('message', result => {
      if (result && result.type === 'progress') {
        if (typeof onProgress === 'function' && Number.isFinite(result.progress)) {
          onProgress(result.progress);
        }
        return;
      }

      if (result && result.type === 'result' && result.ok && result.outputBytes instanceof Uint8Array) {
        const outputBuffer = Buffer.from(
          result.outputBytes.buffer,
          result.outputBytes.byteOffset,
          result.outputBytes.byteLength
        );
        finish(null, { outputBuffer, outputCharacters: Number(result.outputCharacters) || 0 });
        return;
      }

      if (result && result.type === 'result') {
        const error = new Error(result.message || 'Lỗi obfuscate.');
        error.name = result.name || 'Error';
        if (Number.isInteger(result.line)) error.line = result.line;
        if (Number.isInteger(result.column)) error.column = result.column;
        if (typeof result.dialect === 'string') error.dialect = result.dialect;
        if (typeof result.tokenType === 'string') error.tokenType = result.tokenType;
        if (typeof result.tokenValue === 'string') error.tokenValue = result.tokenValue;
        if (Number.isInteger(result.sourceBytes)) error.sourceBytes = result.sourceBytes;
        if (typeof result.sourceSha256 === 'string') error.sourceSha256 = result.sourceSha256;
        finish(error);
      }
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
    const details = [];
    if (error.dialect) details.push('dialect=' + error.dialect);
    if (error.tokenType) details.push('token=' + error.tokenType + (error.tokenValue ? ':' + JSON.stringify(error.tokenValue) : ''));
    if (Number.isInteger(error.sourceBytes)) details.push('input=' + error.sourceBytes + 'B');
    if (error.sourceSha256) details.push('sha256=' + error.sourceSha256.slice(0, 16));
    return error.message + ' (line ' + error.line + ', col ' + error.column +
      (details.length ? '; ' + details.join('; ') : '') + ')';
  }

  return error && error.message ? error.message : 'Đã xảy ra lỗi khi obfuscate.';
}

async function processObfuscation(interaction, loadSource, language = 'auto') {
  let replied = false;
  let pendingProgress = 0;
  let lastProgressEdit = Date.now();
  let progressTimer = null;
  let editChain = Promise.resolve();

  const queueProgress = value => {
    const progress = Math.max(0, Math.min(99, Math.round(value)));
    if (progress <= pendingProgress) return;
    pendingProgress = progress;

    if (progressTimer) return;

    const delay = Math.max(0, PROGRESS_EDIT_INTERVAL_MS - (Date.now() - lastProgressEdit));
    progressTimer = setTimeout(() => {
      progressTimer = null;
      const latest = pendingProgress;
      lastProgressEdit = Date.now();
      editChain = editChain
        .then(() => interaction.editReply({ content: makeProgressMessage(latest) }))
        .catch(error => console.error('Progress message update failed:', error));
    }, delay);
  };

  try {
    await interaction.reply({ content: makeProgressMessage(0) });
    replied = true;

    const result = await enqueueJob(async () => {
      const sourceBytes = await loadSource();
      queueProgress(6);
      const obfuscationStartedAt = process.hrtime.bigint();
      const result = await runObfuscator(sourceBytes, language, queueProgress);
      const elapsedMs = Number(process.hrtime.bigint() - obfuscationStartedAt) / 1000000;
      return { ...result, elapsedMs };
    });
    const { outputBuffer, outputCharacters, elapsedMs } = result;

    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    await editChain;

    const responseLimit = Number(interaction.attachmentSizeLimit) || (10 * 1024 * 1024);

    if (outputBuffer.byteLength > responseLimit) {
      throw new Error('Output exceeds the current Discord attachment limit.');
    }

    const durationText = elapsedMs >= 1000
      ? (elapsedMs / 1000).toFixed(2) + 's'
      : Math.max(1, Math.round(elapsedMs)) + 'ms';

    const metadata = [
      '> **Complete in: ' + durationText + '**',
      '> **File size: ' + formatOutputSize(outputBuffer.byteLength) + '**',
      '> **Characters: ' + outputCharacters.toLocaleString('en-US') + '**'
    ].join('\n');

    await interaction.editReply({
      content: metadata,
      files: [{
        attachment: outputBuffer,
        name: OUTPUT_FILE_NAME
      }]
    });
  } catch (error) {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    await editChain;

    const message = formatError(error);
    console.error('Obfuscator error:', message);

    const reply = {
      content: 'Obfuscation failed: ' + message,
      files: [],
      allowedMentions: { parse: [] }
    };

    if (replied) {
      await interaction.editReply(reply).catch(() => {});
    } else {
      await interaction.reply(reply).catch(() => {});
    }
  }
}

function createInputModal() {
  const sourceInput = new TextInputBuilder()
    .setCustomId('source')
    .setLabel('Lua/Luau code (max 4,000 chars)')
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

client.once(Events.ClientReady, readyClient => {
  readyClient.user.setPresence({
    activities: [{
      name: '/help | /obfuscate',
      type: ActivityType.Playing
    }],
    status: 'idle'
  });

  console.log('Thodev Bot đã đăng nhập: ' + readyClient.user.tag);
  console.log('Build: Thodev ' + BOT_BUILD + ' | Nested-closure bootstrap | concurrency=' + MAX_CONCURRENT_JOBS);
  console.log('Bot status: /help | /obfuscate');
});

client.on(Events.Error, error => {
  console.error('Discord client error:', error);
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isModalSubmit() && interaction.customId === MODAL_CUSTOM_ID) {
      if (!interaction.inGuild()) return;

      const rawSource = interaction.fields.getTextInputValue('source');
      if (rawSource.length >= INPUT_CODE_MAX_LENGTH) {
        await interaction.reply({
          content: 'Input Code has reached Discord’s 4,000-character limit. The pasted script may be incomplete; use Upload File for the full source.'
        });
        return;
      }

      const source = normalizeInputCode(rawSource);
      if (!source.trim()) {
        await interaction.reply({ content: 'Source code is empty.' });
        return;
      }

      await processObfuscation(
        interaction,
        async () => Uint8Array.from(Buffer.from(source, 'utf8'))
      );
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) return;

    if (interaction.commandName === 'help') {
      await interaction.reply({ content: HELP_TEXT });
      return;
    }

    if (interaction.commandName !== 'obfuscate') return;

    const choice = interaction.options.getString('option', true);
    const attachment = interaction.options.getAttachment('file');

    if (choice === 'input') {
      if (attachment) {
        await interaction.reply({ content: 'Choose Input Code without attaching a file, or select Upload File.' });
        return;
      }

      await interaction.showModal(createInputModal());
      return;
    }

    if (choice === 'file') {
      if (!attachment) {
        await interaction.reply({ content: 'Please attach a .lua, .luau or .txt file using the file field.' });
        return;
      }

      const extension = extname(attachment.name || '').toLowerCase();

      if (!['.lua', '.luau', '.txt'].includes(extension)) {
        await interaction.reply({ content: 'Only .lua, .luau and .txt files are supported.' });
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
        await interaction.editReply({ content: message, files: [], allowedMentions: { parse: [] } }).catch(() => {});
      } else {
        await interaction.reply({ content: message, allowedMentions: { parse: [] } }).catch(() => {});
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
