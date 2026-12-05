import 'dotenv/config';
import {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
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
import { createRandomOutputFilename, classifyJobSize, canStartJob, workerResourceLimitsFor, parseMemoryGuardMb } from './bot-runtime-policy.js';
import { hasAcceptedTerms, recordTermsAcceptance, revokeTermsAcceptance } from './tos-store.js';
import { formatOutputSize } from './output-format.js';
import { createDownloadRequestSignal } from './download-signal.js';
import { extname } from 'node:path';

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const CLIENT_ID = process.env.CLIENT_ID?.trim();
const GUILD_ID = process.env.GUILD_ID?.trim() || '';
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024;
const INPUT_CODE_MAX_LENGTH = 4000;
const MAX_PROCESSING_MS = 180000;
const MEMORY_GUARD_MB = parseMemoryGuardMb(process.env.TDEV_MEMORY_GUARD_MB);
const BOT_BUILD = '1.2';
const MODAL_CUSTOM_ID = 'thodev_obfuscate_input_modal';
const SIMPLE_MODAL_CUSTOM_ID = 'thodev_obfuscate_simple_input_modal';
const STOP_BUTTON_PREFIX = 'thodev_stop_obfuscate:';
const TOS_COMMAND = '+obfvf';
const TOS_BUTTON_PREFIX = 'thodev_tos';
const TOS_COLOR = 0x4D9FE6;
const TOS_ACCEPT_COLOR = 0x2EAD66;
const TOS_DECLINE_COLOR = 0xD94B4B;
const STOP_COLOR = 0xD94B4B;
const ERROR_COLOR = 0x393A41;
const LARGE_FILE_COLOR = 0x91BCE8;
const ALLOWED_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MAX_CONCURRENT_LIGHT_JOBS = Math.max(1, Math.min(2, Number.parseInt(
  process.env.TDEV_MAX_CONCURRENT_JOBS || '2', 10
) || 2));
const MAX_QUEUED_JOBS = Math.max(1, Math.min(30, Number.parseInt(process.env.TDEV_MAX_QUEUED_JOBS || '12', 10) || 12));
const PROGRESS_EDIT_INTERVAL_MS = 1200;
const LARGE_FILE_EMBED_THRESHOLD = 1024 * 1024;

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
  '• `/obfuscate`: choose `Upload File` or `Input Code` for the full VM obfuscator (maximum upload 10 MB).',
  '• `/obfuscate-simple`: a lightweight numeric-payload mode for smaller scripts (maximum upload 500 KB).',
  '• Both commands accept `.lua`, `.luau` or `.txt` uploads and also support `Input Code`.',
  '• `Input Code`: opens a Discord form limited to 4,000 characters; use `Upload File` for longer scripts.',
  '• Send `+obfvf` and accept the Terms of Service before using slash commands.'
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
      .setName('obfuscate-simple')
      .setDescription('Lightweight obfuscation for small Lua or Luau scripts.')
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
          .setDescription('Attach a .lua, .luau or .txt file (maximum 500 KB).')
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
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

const jobQueue = [];
const activeProcesses = new Map();
let activeJobs = 0;
let activeLightJobs = 0;
let activeExclusiveJobs = 0;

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

function enqueueJob(task, estimatedBytes = 0, control = null) {
  return new Promise((resolve, reject) => {
    if (control?.cancelled) {
      reject(createAbortError(control.progress));
      return;
    }

    if (jobQueue.length >= MAX_QUEUED_JOBS) {
      const error = new Error('The processing queue is full. Please try again shortly.');
      error.name = 'QueueFullError';
      reject(error);
      return;
    }

    const entry = {
      task,
      resolve,
      reject,
      control,
      jobClass: classifyJobSize(estimatedBytes)
    };
    if (control) control.queueEntry = entry;
    jobQueue.push(entry);
    pumpQueue();
  });
}
function pumpQueue() {
  while (jobQueue.length > 0) {
    const next = jobQueue[0];
    if (!canStartJob(
      next.jobClass,
      activeLightJobs,
      activeExclusiveJobs,
      MAX_CONCURRENT_LIGHT_JOBS
    )) {
      break;
    }

    const job = jobQueue.shift();
    if (job.control) job.control.queueEntry = null;
    if (job.control?.cancelled) {
      job.reject(createAbortError(job.control.progress));
      continue;
    }
    const isLight = job.jobClass === 'light';
    activeJobs++;
    if (isLight) activeLightJobs++;
    else activeExclusiveJobs++;

    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        activeJobs--;
        if (isLight) activeLightJobs--;
        else activeExclusiveJobs--;
        pumpQueue();
      });
  }
}

function cancelObfuscation(control) {
  if (!control || control.cancelled || control.finished) return false;
  control.cancelled = true;
  control.abortController?.abort();

  if (typeof control.cancelWorker === 'function') {
    control.cancelWorker();
    return true;
  }

  const queuedIndex = jobQueue.findIndex(entry => entry.control === control);
  if (queuedIndex >= 0) {
    const [entry] = jobQueue.splice(queuedIndex, 1);
    control.queueEntry = null;
    entry.reject(createAbortError(control.progress));
    pumpQueue();
  }
  return true;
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

function createUserInputError(message) {
  const error = new Error(message);
  error.name = 'UserInputError';
  return error;
}

function createBulletEmbed(title, description, color = ERROR_COLOR) {
  const quotedDescription = String(description || '')
    .split('\n')
    .map(line => line.trim() ? '> ' + line : '>')
    .join('\n');

  const embed = new EmbedBuilder()
    .setColor(color)
    .setDescription(quotedDescription.slice(0, 4096));
  if (title) embed.setTitle(title);
  return embed;
}

function createLargeFileStatusEmbed(description) {
  return createBulletEmbed('', description, LARGE_FILE_COLOR);
}

function createStopButtonRow(processId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(STOP_BUTTON_PREFIX + processId)
      .setLabel('Stop Obfuscate')
      .setStyle(ButtonStyle.Danger)
  );
}

function createAbortError(progress = 0) {
  const error = new Error('The obfuscation process was stopped by the user.');
  error.name = 'AbortError';
  error.progress = Math.max(0, Math.min(99, Math.round(Number(progress) || 0)));
  return error;
}

function createTosEmbed() {
  const terms = [
    '**English**',
    '• Use only scripts that you own or have permission to process.',
    '• Do not submit malware, credential theft code, or scripts intended to harm people, games, or services.',
    '• Do not use the bot to violate copyright, platform rules, or another party’s security.',
    '• You are responsible for reviewing and testing generated output. Obfuscation is not a guarantee that code cannot be reversed or that every script will work.',
    '• The bot may queue, limit, or reject requests to protect service stability.',
    '• A record of your acceptance (Discord user ID, Terms version, and timestamp) is stored to enforce this requirement.',
    '',
    '**Tiếng Việt**',
    '• Chỉ sử dụng script do bạn sở hữu hoặc được chủ sở hữu cho phép xử lý.',
    '• Không gửi mã độc, mã đánh cắp thông tin hoặc script nhằm gây hại cho người khác, trò chơi hay dịch vụ.',
    '• Không sử dụng bot để vi phạm bản quyền, quy định nền tảng hoặc xâm phạm bảo mật của bên khác.',
    '• Bạn chịu trách nhiệm kiểm tra và thử nghiệm output. Obfuscate không đảm bảo mã không thể bị dịch ngược hoặc mọi script đều chạy đúng.',
    '• Bot có thể xếp hàng, giới hạn hoặc từ chối yêu cầu để bảo vệ tính ổn định của dịch vụ.',
    '• Bot lưu bản ghi chấp thuận gồm Discord user ID, phiên bản điều khoản và thời điểm chấp thuận để xác minh quyền sử dụng.'
  ];
  return createBulletEmbed('Tos', terms.join('\n'), TOS_COLOR);
}

function createTosButtons(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(TOS_BUTTON_PREFIX + ':accept:' + userId)
      .setLabel('Accept')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(TOS_BUTTON_PREFIX + ':decline:' + userId)
      .setLabel('Decline')
      .setStyle(ButtonStyle.Secondary)
  );
}

async function sendCannotProcess(interaction, description) {
  await interaction.reply({
    embeds: [createBulletEmbed('Cannot process', description)],
    allowedMentions: { parse: [] }
  });
}

function translateLuaError(error) {
  const message = String(error?.message || '');
  const translations = [
    [/Newline trong chuỗi ngắn/i, 'A short string contains an unescaped line break.'],
    [/Escape chưa hoàn chỉnh/i, 'The string ends with an incomplete escape sequence.'],
    [/Escape .*không hợp lệ|Escape không hợp lệ/i, 'The string contains an invalid escape sequence.'],
    [/Escape thập phân > 255/i, 'A decimal escape value must be between 0 and 255.'],
    [/Mã Unicode không hợp lệ/i, 'The string contains an invalid Unicode code point.'],
    [/Chuỗi chưa đóng|Long string chưa đóng/i, 'A string or long-bracket string is not closed.'],
    [/Block comment chưa đóng/i, 'A long comment is not closed.'],
    [/Hex float không hợp lệ|Hex exponent cần số/i, 'The hexadecimal number literal is invalid.'],
    [/Exponent cần số/i, 'The number exponent is missing its digits.'],
    [/Số không hữu hạn/i, 'The numeric literal is not a finite number.'],
    [/Ký tự không hợp lệ/i, 'The source contains an invalid character.'],
    [/Cú pháp goto\/label/i, 'Goto and label syntax is recognized but is not supported by the current VM.'],
    [/Lua 5\.4 <close>/i, 'Lua 5.4 <close> requires scope cleanup through __close, which the current VM does not fully support.'],
    [/Lua 5\.5 explicit global/i, 'Lua 5.5 explicit global declarations are not yet supported by the current VM.'],
    [/Mong đợi tên/i, 'An identifier was expected at this location.'],
    [/Kiểu dữ liệu hoặc dấu ngoặc chưa đóng/i, 'A type annotation or closing delimiter is missing.'],
    [/Thiếu kiểu dữ liệu sau dấu hai chấm/i, 'A type annotation is missing after the colon.'],
    [/Kiểu dữ liệu không hợp lệ/i, 'The type annotation is invalid.'],
    [/Danh sách thuộc tính Luau không được để trống/i, 'The Luau attribute list cannot be empty.'],
    [/Thuộc tính Luau chưa được hỗ trợ/i, 'The specified Luau attribute is not supported.'],
    [/Thuộc tính Luau chỉ có thể đứng trước khai báo hàm/i, 'Luau attributes can only appear before a function declaration.'],
    [/Luau const declarations require an initializer/i, 'A Luau const declaration must have an initializer.'],
    [/Thuộc tính local chưa được hỗ trợ/i, 'The specified local variable attribute is not supported.'],
    [/<const> yêu cầu Lua 5\.4 hoặc Lua 5\.5/i, 'The <const> attribute requires Lua 5.4 or Lua 5.5.'],
    [/Cần "in"/i, 'The generic for statement is missing the in keyword.'],
    [/Lvalue không hợp lệ/i, 'The assignment target is invalid.'],
    [/Câu lệnh phải là gán hoặc gọi hàm/i, 'A statement must be an assignment or a function call.'],
    [/Named variadic arguments .*require Lua 5\.5/i, 'Named variadic arguments require Lua 5.5.'],
    [/Biểu thức nội suy có phần dư không hợp lệ/i, 'The interpolated expression contains unexpected trailing tokens.'],
    [/Mong đợi identifier hoặc \(expr\)/i, 'An identifier or parenthesized expression was expected.'],
    [/Không tìm thấy đối số hợp lệ cho lời gọi hàm/i, 'No valid argument was found for the function call.'],
    [/Toán tử gán chưa được hỗ trợ/i, 'This assignment operator is not supported by the current VM.'],
    [/break ngoài loop/i, 'The break statement must be inside a loop.'],
    [/continue ngoài loop/i, 'The continue statement must be inside a loop.'],
    [/Expression chưa hỗ trợ: (.+)/i, match => 'This expression is not supported: ' + match[1] + '.'],
    [/Statement chưa hỗ trợ: (.+)/i, match => 'This statement is not supported: ' + match[1] + '.'],
    [/Register VM không hợp lệ khi xáo trộn/i, 'The source produced an invalid VM register layout.'],
    [/Upvalue register không hợp lệ/i, 'The source produced an invalid captured-variable register.'],
    [/Hằng số chuỗi chứa ký tự không hợp lệ/i, 'A string constant contains an unsupported character.'],
    [/Superoperator jump target không hợp lệ/i, 'The source produced an invalid virtual-machine jump target.']
  ];

  for (const [pattern, translation] of translations) {
    const match = message.match(pattern);
    if (match) return typeof translation === 'function' ? translation(match) : translation;
  }

  if (/[À-ỹĐđ]/.test(message)) {
    return 'The Lua/Luau source contains syntax or a language feature that the current parser cannot process.';
  }
  return message || 'The Lua/Luau source could not be processed.';
}

function errorPresentation(error, duringProcessing = false) {
  if (error?.name === 'LuaToolError') {
    let description = translateLuaError(error);
    if (Number.isInteger(error.line) && Number.isInteger(error.column)) {
      description += ' (line ' + error.line + ', column ' + error.column + ').';
    }
    return { title: 'Cannot process', description };
  }

  if (error?.name === 'UserInputError') {
    return { title: 'Cannot process', description: error.message };
  }

  if (error?.name === 'QueueFullError') {
    return {
      title: 'Cannot process',
      description: 'The processing queue is currently full. Please try again shortly.'
    };
  }

  if (duringProcessing) {
    return {
      title: 'Error during the obfuscation process',
      description: 'An error occurred during the obfuscation process.'
    };
  }

  return {
    title: 'Error during obfuscation',
    description: 'An error occurred during obfuscation.'
  };
}

async function readResponseLimited(response, maxBytes) {
  if (!response.body) {
    throw createUserInputError('The uploaded file could not be read.');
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
        throw createUserInputError('The uploaded file exceeds the allowed processing limit of ' + formatBytes(maxBytes) + '.');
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

async function downloadSource(attachment, allowedBytes, signal = null) {
  const url = new URL(attachment.url);

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !ALLOWED_HOSTS.has(url.hostname)
  ) {
    throw createUserInputError('The attachment source is invalid.');
  }

  if (attachment.size > allowedBytes) {
    throw createUserInputError('The file exceeds the allowed upload limit of ' + formatBytes(allowedBytes) + '.');
  }

  const request = createDownloadRequestSignal(signal, 60000);
  try {
    const response = await fetch(url, {
      signal: request.signal,
      redirect: 'error'
    });

    if (!response.ok) {
      const error = new Error('The attachment could not be downloaded from Discord.');
      error.name = 'ProcessError';
      throw error;
    }

    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > allowedBytes) {
      throw createUserInputError('The file exceeds the allowed upload limit of ' + formatBytes(allowedBytes) + '.');
    }

    const buffer = await readResponseLimited(response, allowedBytes);
    if (buffer.length === 0) throw createUserInputError('The uploaded file is empty.');

    return buffer;
  } finally {
    request.cleanup();
  }
}

function runObfuscator(sourceBytes, language, onProgress, estimatedBytes = sourceBytes?.byteLength || 0, mode = 'standard', control = null) {
  return new Promise((resolve, reject) => {
    if (control?.cancelled) {
      reject(createAbortError(control.progress));
      return;
    }

    const transferableBytes = sourceBytes instanceof Uint8Array &&
      sourceBytes.byteOffset === 0 &&
      sourceBytes.byteLength === sourceBytes.buffer.byteLength
      ? sourceBytes
      : Uint8Array.from(sourceBytes);

    const worker = new Worker(new URL('./obfuscate-worker.js', import.meta.url), {
      workerData: {
        sourceBytes: transferableBytes,
        language,
        mode
      },
      transferList: [transferableBytes.buffer],
      resourceLimits: workerResourceLimitsFor(estimatedBytes)
    });

    let settled = false;
    let overLimitSamples = 0;
    const timeout = setTimeout(() => {
      if (settled) return;
      worker.terminate().catch(() => {});
      const error = new Error('The obfuscation task exceeded its processing time limit.');
      error.name = 'ProcessError';
      finish(error);
    }, MAX_PROCESSING_MS);
    const memoryGuard = MEMORY_GUARD_MB > 0 ? setInterval(() => {
      if (process.memoryUsage().rss > MEMORY_GUARD_MB * 1024 * 1024) {
        overLimitSamples++;
      } else {
        overLimitSamples = 0;
      }
      if (overLimitSamples >= 2 && !settled) {
        const error = new Error('The task was stopped because the bot reached its memory safety threshold.');
        error.name = 'ProcessError';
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
      if (control) {
        control.worker = null;
        control.cancelWorker = null;
      }
      if (error) reject(error);
      else resolve(output);
    };

    if (control) {
      control.worker = worker;
      control.cancelWorker = () => {
        if (settled) return;
        const error = createAbortError(control.progress);
        worker.terminate().catch(() => {});
        finish(error);
      };
      if (control.cancelled) control.cancelWorker();
    }

    worker.on('message', result => {
      if (result && result.type === 'progress') {
        if (control && Number.isFinite(result.progress)) {
          control.progress = Math.max(0, Math.min(99, Math.round(result.progress)));
        }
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
        const error = new Error(result.message || 'The obfuscation worker failed.');
        error.name = result.name === 'LuaToolError' ? 'LuaToolError' : 'ProcessError';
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
        const error = new Error('The obfuscation worker stopped unexpectedly.');
        error.name = 'ProcessError';
        finish(error);
      } else if (!settled) {
        const error = new Error('The obfuscation worker exited without returning output.');
        error.name = 'ProcessError';
        finish(error);
      }
    });
  });
}

async function processObfuscation(interaction, loadSource, language = 'auto', estimatedSourceBytes = 0, mode = 'standard') {
  const control = {
    id: interaction.id,
    ownerId: interaction.user.id,
    progress: 0,
    cancelled: false,
    finished: false,
    abortController: new AbortController(),
    worker: null,
    cancelWorker: null,
    queueEntry: null
  };
  activeProcesses.set(interaction.id, control);

  let replied = false;
  let pendingProgress = 0;
  let lastProgressEdit = Date.now();
  let progressTimer = null;
  let editChain = Promise.resolve();

  const queueProgress = value => {
    const progress = Math.max(0, Math.min(99, Math.round(value)));
    if (progress <= pendingProgress || control.cancelled) return;
    pendingProgress = progress;
    control.progress = progress;

    if (progressTimer) return;

    const delay = Math.max(0, PROGRESS_EDIT_INTERVAL_MS - (Date.now() - lastProgressEdit));
    progressTimer = setTimeout(() => {
      progressTimer = null;
      const latest = pendingProgress;
      lastProgressEdit = Date.now();
      editChain = editChain
        .then(() => interaction.editReply({
          content: makeProgressMessage(latest),
          embeds: estimatedSourceBytes >= LARGE_FILE_EMBED_THRESHOLD
            ? [createLargeFileStatusEmbed('The file is quite large, please wait a moment...')]
            : [],
          components: [createStopButtonRow(interaction.id)]
        }))
        .catch(error => console.error('Progress message update failed:', error));
    }, delay);
  };

  try {
    const isLargeFile = estimatedSourceBytes >= LARGE_FILE_EMBED_THRESHOLD;
    await interaction.reply({
      content: makeProgressMessage(0),
      embeds: isLargeFile
        ? [createLargeFileStatusEmbed('The file is quite large, please wait a moment...')]
        : [],
      components: [createStopButtonRow(interaction.id)]
    });
    replied = true;

    const result = await enqueueJob(async () => {
      if (control.cancelled) throw createAbortError(control.progress);
      const sourceBytes = await loadSource(control.abortController.signal);
      if (control.cancelled) throw createAbortError(control.progress);
      queueProgress(6);
      const obfuscationStartedAt = process.hrtime.bigint();
      const result = await runObfuscator(
        sourceBytes,
        language,
        queueProgress,
        estimatedSourceBytes,
        mode,
        control
      );
      const elapsedMs = Number(process.hrtime.bigint() - obfuscationStartedAt) / 1000000;
      return { ...result, elapsedMs };
    }, estimatedSourceBytes, control);

    control.finished = true;
    activeProcesses.delete(interaction.id);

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
      embeds: isLargeFile
        ? [createLargeFileStatusEmbed('The process will be improved in the near future.')]
        : [],
      components: [],
      files: [{
        attachment: outputBuffer,
        name: createRandomOutputFilename()
      }]
    });
  } catch (caughtError) {
    const error = control.cancelled
      ? createAbortError(control.progress)
      : caughtError;

    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    await editChain;

    if (error?.name === 'AbortError') {
      const stoppedAt = Math.max(0, Math.min(99, Math.round(error.progress ?? control.progress)));
      await interaction.editReply({
        content: null,
        embeds: [createBulletEmbed(
          'Stop Process Obfuscate',
          '• You stopped obfuscate in ' + stoppedAt + '%',
          STOP_COLOR
        )],
        components: [],
        files: [],
        allowedMentions: { parse: [] }
      }).catch(() => {});
      return;
    }

    const presentation = errorPresentation(error, error?.name !== 'QueueFullError');
    console.error('Obfuscator error:', error?.stack || error?.message || error);

    const reply = {
      content: null,
      embeds: [createBulletEmbed(presentation.title, presentation.description)],
      components: [],
      files: [],
      allowedMentions: { parse: [] }
    };

    if (replied) {
      await interaction.editReply(reply).catch(() => {});
    } else {
      await interaction.reply(reply).catch(() => {});
    }
  } finally {
    control.finished = true;
    activeProcesses.delete(interaction.id);
    control.worker = null;
    control.cancelWorker = null;
  }
}
function createInputModal(mode = 'standard') {
  const sourceInput = new TextInputBuilder()
    .setCustomId('source')
    .setLabel('Lua/Luau code (max 4,000 chars)')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('print("hello")')
    .setMinLength(1)
    .setMaxLength(INPUT_CODE_MAX_LENGTH)
    .setRequired(true);

  return new ModalBuilder()
    .setCustomId(mode === 'simple' ? SIMPLE_MODAL_CUSTOM_ID : MODAL_CUSTOM_ID)
    .setTitle('Input Code')
    .addComponents(
      new ActionRowBuilder().addComponents(sourceInput)
    );
}

client.once(Events.ClientReady, readyClient => {
  readyClient.user.setPresence({
    activities: [{
      name: '+obfvf | /help | /obfuscate | /obfuscate-simple',
      type: ActivityType.Playing
    }],
    status: 'idle'
  });

  console.log('Thodev Bot đã đăng nhập: ' + readyClient.user.tag);
  console.log('Build: Thodev ' + BOT_BUILD + ' | Adaptive queue + ToS gate | light-concurrency=' + MAX_CONCURRENT_LIGHT_JOBS);
  console.log('Bot status: +obfvf | /help | /obfuscate | /obfuscate-simple');
});

client.on(Events.Error, error => {
  console.error('Discord client error:', error);
});

client.on(Events.MessageCreate, async message => {
  if (message.author.bot || !message.inGuild()) return;
  if (message.content.trim().toLowerCase() !== TOS_COMMAND) return;

  try {
    if (await hasAcceptedTerms(message.author.id)) {
      await message.reply({
        content: 'You have already verified.',
        allowedMentions: { parse: [], repliedUser: false }
      });
      return;
    }
  } catch (error) {
    console.error('ToS verification lookup failed:', error?.stack || error);
    await message.reply({
      embeds: [createBulletEmbed('Error during obfuscation', 'An error occurred during obfuscation.')],
      allowedMentions: { parse: [], repliedUser: false }
    }).catch(replyError => console.error('ToS verification error reply failed:', replyError));
    return;
  }

  await message.reply({
    embeds: [createTosEmbed()],
    components: [createTosButtons(message.author.id)],
    allowedMentions: { parse: [], repliedUser: false }
  }).catch(error => console.error('ToS message failed:', error));
});

async function handleStopButton(interaction) {
  if (!interaction.customId.startsWith(STOP_BUTTON_PREFIX)) return false;

  const processId = interaction.customId.slice(STOP_BUTTON_PREFIX.length);
  const control = activeProcesses.get(processId);

  if (!control || control.finished || control.cancelled) {
    await interaction.reply({
      content: 'This obfuscation process is no longer running.',
      ephemeral: true,
      allowedMentions: { parse: [] }
    });
    return true;
  }

  if (interaction.user.id !== control.ownerId) {
    await interaction.reply({
      content: 'Only the user who started this obfuscation can stop it.',
      ephemeral: true,
      allowedMentions: { parse: [] }
    });
    return true;
  }

  await interaction.deferUpdate();
  cancelObfuscation(control);
  return true;
}

async function handleTosButton(interaction) {
  if (!interaction.customId.startsWith(TOS_BUTTON_PREFIX + ':')) return false;
  const [, action, ownerId] = interaction.customId.split(':');

  if (!['accept', 'decline'].includes(action) || !ownerId) return true;
  if (interaction.user.id !== ownerId) {
    await interaction.reply({
      embeds: [createBulletEmbed('Cannot process', 'Only the user who requested these terms can choose these buttons.')],
      ephemeral: true,
      allowedMentions: { parse: [] }
    });
    return true;
  }

  if (action === 'accept') {
    try {
      await recordTermsAcceptance(interaction.user.id);
      await interaction.update({
        embeds: [createBulletEmbed(
          'Accept tos',
          'Your acceptance has been recorded. You can now use the slash commands.',
          TOS_ACCEPT_COLOR
        )],
        components: []
      });
    } catch (error) {
      console.error('ToS acceptance could not be saved:', error?.stack || error);
      await interaction.reply({
        embeds: [createBulletEmbed('Error during obfuscation', 'An error occurred during obfuscation.')],
        ephemeral: true,
        allowedMentions: { parse: [] }
      }).catch(() => {});
    }
    return true;
  }

  try {
    await revokeTermsAcceptance(interaction.user.id);
    await interaction.update({
      embeds: [createBulletEmbed(
        'Decline tos',
        'You declined the Terms of Service. Slash commands remain locked. Run +obfvf again to review the terms.',
        TOS_DECLINE_COLOR
      )],
      components: []
    });
  } catch (error) {
    console.error('ToS decline could not be saved:', error?.stack || error);
    await interaction.reply({
      embeds: [createBulletEmbed('Error during obfuscation', 'An error occurred during obfuscation.')],
      ephemeral: true,
      allowedMentions: { parse: [] }
    }).catch(() => {});
  }
  return true;
}

async function requireAcceptedTerms(interaction) {
  try {
    if (await hasAcceptedTerms(interaction.user.id)) return true;
  } catch (error) {
    console.error('ToS verification storage error:', error?.stack || error);
    await interaction.reply({
      embeds: [createBulletEmbed('Error during obfuscation', 'An error occurred during obfuscation.')],
      ephemeral: true,
      allowedMentions: { parse: [] }
    }).catch(() => {});
    return false;
  }

  await interaction.reply({
    embeds: [createBulletEmbed(
      'Verification required',
      'Run +obfvf and accept the Terms of Service before using slash commands.'
    )],
    ephemeral: true,
    allowedMentions: { parse: [] }
  });
  return false;
}

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isButton() && interaction.customId.startsWith(STOP_BUTTON_PREFIX)) {
      await handleStopButton(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(TOS_BUTTON_PREFIX + ':')) {
      await handleTosButton(interaction);
      return;
    }

    if (interaction.isModalSubmit() && [MODAL_CUSTOM_ID, SIMPLE_MODAL_CUSTOM_ID].includes(interaction.customId)) {
      if (!interaction.inGuild()) return;
      if (!await requireAcceptedTerms(interaction)) return;

      const rawSource = interaction.fields.getTextInputValue('source');
      if (rawSource.length >= INPUT_CODE_MAX_LENGTH) {
        await sendCannotProcess(interaction, 'Input Code has reached Discord’s 4,000-character limit. The pasted script may be incomplete; use Upload File for the full source.');
        return;
      }

      const source = normalizeInputCode(rawSource);
      if (!source.trim()) {
        await sendCannotProcess(interaction, 'The source code is empty.');
        return;
      }

      const mode = interaction.customId === SIMPLE_MODAL_CUSTOM_ID ? 'simple' : 'standard';
      await processObfuscation(
        interaction,
        async () => Uint8Array.from(Buffer.from(source, 'utf8')),
        'auto',
        Buffer.byteLength(source, 'utf8'),
        mode
      );
      return;
    }

    if (!interaction.isChatInputCommand()) return;
    if (!interaction.inGuild()) return;
    if (!await requireAcceptedTerms(interaction)) return;

    if (interaction.commandName === 'help') {
      await interaction.reply({ content: HELP_TEXT });
      return;
    }

    if (!['obfuscate', 'obfuscate-simple'].includes(interaction.commandName)) return;
    const mode = interaction.commandName === 'obfuscate-simple' ? 'simple' : 'standard';

    const choice = interaction.options.getString('option', true);
    const attachment = interaction.options.getAttachment('file');

    if (choice === 'input') {
      if (attachment) {
        await sendCannotProcess(interaction, 'Choose Input Code without an attachment, or select Upload File.');
        return;
      }

      await interaction.showModal(createInputModal(mode));
      return;
    }

    if (choice === 'file') {
      if (!attachment) {
        await sendCannotProcess(interaction, 'Attach a .lua, .luau, or .txt file in the file field.');
        return;
      }

      const extension = extname(attachment.name || '').toLowerCase();

      if (!['.lua', '.luau', '.txt'].includes(extension)) {
        await sendCannotProcess(interaction, 'Only .lua, .luau, and .txt files are supported.');
        return;
      }

      const sourceLimit = mode === 'simple' ? MAX_SIMPLE_SOURCE_BYTES : MAX_SOURCE_BYTES;
      const discordLimit = Number(interaction.attachmentSizeLimit) || sourceLimit;
      const allowedBytes = Math.min(sourceLimit, discordLimit);

      if (attachment.size > allowedBytes) {
        await sendCannotProcess(interaction, 'The file exceeds the allowed upload limit of ' + formatBytes(allowedBytes) + '.');
        return;
      }

      await processObfuscation(
        interaction,
        signal => downloadSource(attachment, allowedBytes, signal),
        extension === '.luau' ? 'luau' : 'auto',
        attachment.size,
        mode
      );
    }
  } catch (error) {
    console.error('Interaction error:', error);
    const presentation = errorPresentation(error, false);
    const response = {
      content: null,
      embeds: [createBulletEmbed(presentation.title, presentation.description)],
      files: [],
      allowedMentions: { parse: [] }
    };

    if (interaction.isRepliable()) {
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply(response).catch(() => {});
      } else {
        await interaction.reply(response).catch(() => {});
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
  console.error('Bot startup failed:', error);
  process.exit(1);
});
