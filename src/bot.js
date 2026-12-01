require('dotenv').config();

const {
  REST,
  Routes,
  SlashCommandBuilder,
  Client,
  Events,
  GatewayIntentBits,
  ApplicationCommandType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require('discord.js');
const axios = require('axios');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { pipeline } = require('stream');
const { promisify } = require('util');
const { spawn } = require('child_process');
const { isAllowedMediaUrl } = require('./media-url');

const pipelineAsync = promisify(pipeline);

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const FFMPEG_PATH = process.env.FFMPEG_PATH || 'ffmpeg';
const MAX_DIM = parseInt(process.env.MAX_DIM || '640', 10); // Downscale to reduce CPU load.
const GIF_FPS = parseInt(process.env.GIF_FPS || '15', 10);
const MP4_FPS = parseInt(process.env.MP4_FPS || '24', 10);
const SLOW_PRESET_DIVISORS = {
  25: '0.75',
  35: '0.65',
  45: '0.55',
  50: '0.5',
};

const commands = [
  new SlashCommandBuilder()
    .setName('bwgif')
    .setDescription('Convert GIF, MP4, M4S, MOV, or WebP to grayscale and optionally slow playback.')
    .addAttachmentOption((option) =>
      option
        .setName('media')
        .setDescription('GIF, MP4, M4S, MOV, or WebP file (optional if using a URL).')
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('url')
        .setDescription('Direct URL to a GIF/MP4/M4S/MOV/WebP file.')
        .setRequired(false),
    )
    .addBooleanOption((option) =>
      option
        .setName('slow')
        .setDescription('Reduce playback speed by 25%.')
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('slow-percent')
        .setDescription('Slow playback by a percentage.')
        .addChoices(
          { name: '25% slower', value: 25 },
          { name: '35% slower', value: 35 },
          { name: '45% slower', value: 45 },
          { name: '50% slower', value: 50 },
        )
        .setRequired(false),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('bwgif-form')
    .setDescription('Open a form to convert media to greyscale.')
    .toJSON(),
  {
    name: 'Convert video to BandW',
    type: ApplicationCommandType.Message,
  },
  {
    name: 'Convert video to BandW slow 25%',
    type: ApplicationCommandType.Message,
  },
  {
    name: 'Convert video to BandW slow 35%',
    type: ApplicationCommandType.Message,
  },
  {
    name: 'Convert video to BandW slow 45%',
    type: ApplicationCommandType.Message,
  },
  {
    name: 'Convert video to BandW slow 50%',
    type: ApplicationCommandType.Message,
  },
];

const CONTEXT_SLOW_COMMANDS = {
  'Convert video to BandW': null,
  'Convert video to BandW slow 25%': 25,
  'Convert video to BandW slow 35%': 35,
  'Convert video to BandW slow 45%': 45,
  'Convert video to BandW slow 50%': 50,
};

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
}

async function downloadFile(url, destination) {
  if (!isAllowedMediaUrl(url)) throw new Error('Media host is not allowed.');
  const response = await axios.get(url, {
    responseType: 'stream',
    timeout: 30_000,
    maxRedirects: 0,
    proxy: false,
  });
  await pipelineAsync(response.data, fs.createWriteStream(destination));
}

async function fetchContentType(url) {
  if (!isAllowedMediaUrl(url)) return null;
  try {
    const response = await axios.head(url, { timeout: 5000, maxRedirects: 0, proxy: false });
    return response.headers['content-type']?.toLowerCase() || null;
  } catch {
    return null;
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG_PATH, ['-nostdin', ...args]);
    let stderr = '';

    ff.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    ff.on('error', (err) => {
      if (err.code === 'ENOENT') {
        reject(new Error('FFmpeg was not found. Install it or set FFMPEG_PATH.'));
      } else {
        reject(err);
      }
    });

    ff.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
      }
    });
  });
}

async function generatePalette(inputPath, palettePath, slowPercent, mediaType) {
  const slowFilter = getSlowFilter(slowPercent);
  const scaleFilter = `scale='min(${MAX_DIM},iw)':-1:flags=lanczos`;
  const filter = [slowFilter, scaleFilter, `fps=${GIF_FPS}`, 'format=gray', 'palettegen']
    .filter(Boolean)
    .join(',');
  const args = ['-y'];
  if (mediaType === 'webp') {
    args.push('-analyzeduration', '50M', '-probesize', '50M', '-err_detect', 'ignore_err');
  }
  args.push('-i', inputPath, '-vf', filter, palettePath);
  await runFfmpeg(args);
}

async function remapGif(inputPath, palettePath, outputPath, slowPercent, mediaType) {
  const slowFilter = getSlowFilter(slowPercent);
  const scaleFilter = `scale='min(${MAX_DIM},iw)':-1:flags=lanczos`;
  const filterComplex = `[0:v]${slowFilter ? `${slowFilter},` : ''}${scaleFilter},fps=${GIF_FPS},format=gray[x];[x][1:v]paletteuse=dither=floyd_steinberg`;
  const args = ['-y'];
  if (mediaType === 'webp') {
    args.push('-analyzeduration', '50M', '-probesize', '50M', '-err_detect', 'ignore_err');
  }
  args.push('-i', inputPath, '-i', palettePath, '-filter_complex', filterComplex, '-loop', '0', outputPath);
  await runFfmpeg(args);
}

async function processWebpWithFallback(inputPath, palettePath, outputPath, slowPercent) {
  try {
    await generatePalette(inputPath, palettePath, slowPercent, 'webp');
    await remapGif(inputPath, palettePath, outputPath, slowPercent, 'webp');
    return;
  } catch (primaryErr) {
    // Fallback: force WebP demuxer, large probe buffers, and ignore minor errors.
    const slowFilter = getSlowFilter(slowPercent);
    const paletteArgs = [
      '-y',
      '-f',
      'webp',
      '-analyzeduration',
      '100M',
      '-probesize',
      '100M',
      '-ignore_unknown',
      '-i',
      inputPath,
      '-vf',
      `${slowFilter ? `${slowFilter},` : ''}format=gray,palettegen`,
      palettePath,
    ];
    const remapArgs = [
      '-y',
      '-f',
      'webp',
      '-analyzeduration',
      '100M',
      '-probesize',
      '100M',
      '-ignore_unknown',
      '-i',
      inputPath,
      '-i',
      palettePath,
      '-filter_complex',
      `[0:v]${slowFilter ? `${slowFilter},` : ''}format=gray[x];[x][1:v]paletteuse`,
      '-loop',
      '0',
      outputPath,
    ];

    try {
      await runFfmpeg(paletteArgs);
      await runFfmpeg(remapArgs);
    } catch (fallbackErr) {
      throw new Error(`WEBP_DECODE_FAILED:${fallbackErr.message || primaryErr.message}`);
    }
  }
}

async function processVideo(inputPath, outputPath, slowPercent) {
  const scaleFilter = `scale='min(${MAX_DIM},iw)':-1:flags=lanczos`;
  const filters = [
    getSlowFilter(slowPercent),
    scaleFilter,
    `fps=${MP4_FPS}`,
    'hue=s=0',
    'format=yuv420p',
  ].filter(Boolean);

  const args = [
    '-y',
    '-i',
    inputPath,
    '-vf',
    filters.join(','),
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
  ];

  if (slowPercent) {
    // Drop audio when slowing down to avoid desync; keeps processing simple and predictable.
    args.push('-an');
  } else {
    args.push('-c:a', 'copy');
  }

  args.push('-movflags', '+faststart', outputPath);
  await runFfmpeg(args);
}

async function processMedia(url, mediaType, slowPercent) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bwgif-'));
  const inputExt =
    mediaType === 'gif' ? '.gif' : mediaType === 'mp4' ? '.mp4' : mediaType === 'm4s' ? '.m4s' : '.webp';
  const isMp4Like = mediaType === 'mp4' || mediaType === 'm4s';
  const outputExt = isMp4Like ? '.mp4' : '.gif'; // WebP and GIF output as GIF for wider codec support.
  const inputPath = path.join(tempDir, `input${inputExt}`);
  const outputPath = path.join(tempDir, `output${outputExt}`);

  try {
    await downloadFile(url, inputPath);

    if (mediaType === 'gif') {
      const palettePath = path.join(tempDir, 'palette.png');
      await generatePalette(inputPath, palettePath, slowPercent, mediaType);
      await remapGif(inputPath, palettePath, outputPath, slowPercent, mediaType);
    } else if (mediaType === 'webp') {
      const palettePath = path.join(tempDir, 'palette.png');
      await processWebpWithFallback(inputPath, palettePath, outputPath, slowPercent);
    } else if (isMp4Like) {
      await processVideo(inputPath, outputPath, slowPercent);
    } else {
      throw new Error('Unsupported media type.');
    }

    return outputPath;
  } finally {
    // Clean up temp files after a short delay to let Discord upload finish.
    setTimeout(() => {
      fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }, 10_000);
  }
}

function validateAttachment(attachment) {
  const mediaType = detectMediaType(attachment);
  return Boolean(mediaType);
}

function detectMediaType(attachment) {
  const name = attachment.name?.toLowerCase() || '';
  const content = attachment.contentType?.toLowerCase() || '';

  if (name.endsWith('.gif') || content.includes('gif')) return 'gif';
  if (name.endsWith('.mp4') || name.endsWith('.mov') || content.includes('mp4') || content.includes('quicktime') || content.includes('video/mp4')) return 'mp4';
  if (name.endsWith('.m4s') || content.includes('m4s')) return 'm4s';
  if (content.startsWith('video/')) return 'mp4'; // Fallback for iOS uploads that drop extensions.
  if (name.endsWith('.webp') || content.includes('webp')) return 'webp';
  return null;
}

function detectMediaTypeFromUrl(url, contentTypeHint) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const pathname = parsed.pathname.toLowerCase();
  const ct = contentTypeHint?.toLowerCase() || '';

  if (pathname.endsWith('.gif') || ct.includes('gif')) return 'gif';
  if (pathname.endsWith('.mp4') || pathname.endsWith('.mov') || ct.includes('mp4') || ct.includes('quicktime')) return 'mp4';
  if (pathname.endsWith('.m4s') || ct.includes('m4s')) return 'm4s';
  if (pathname.endsWith('.webp') || ct.includes('webp')) return 'webp';
  if (ct.startsWith('video/')) return 'mp4';
  return null;
}

function getSlowFilter(slowPercent) {
  if (!slowPercent) return null;
  const divisor = SLOW_PRESET_DIVISORS[slowPercent];
  if (!divisor) return null;
  return `setpts=PTS/${divisor}`;
}

function parseSlowPercentInput(value) {
  if (!value) return { slowPercent: null, invalid: false };
  const normalized = value.trim().toLowerCase();
  if (!normalized) return { slowPercent: null, invalid: false };
  if (['false', 'no', '0', 'n', 'off'].includes(normalized)) {
    return { slowPercent: null, invalid: false };
  }
  if (['true', 'yes', '1', 'y', 'slow'].includes(normalized)) {
    return { slowPercent: 25, invalid: false };
  }
  const cleaned = normalized.replace('%', '');
  if (Object.prototype.hasOwnProperty.call(SLOW_PRESET_DIVISORS, cleaned)) {
    return { slowPercent: Number(cleaned), invalid: false };
  }
  return { slowPercent: null, invalid: true };
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async () => {
  console.log('MakeTheGifHot is ready.');
  try {
    await registerCommands();
    console.log('Slash commands registered.');
  } catch (err) {
    console.error('Failed to register slash commands:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (
    interaction.isMessageContextMenuCommand() &&
    Object.prototype.hasOwnProperty.call(CONTEXT_SLOW_COMMANDS, interaction.commandName)
  ) {
    const targetMessage = interaction.targetMessage;
    const attachment = [...targetMessage.attachments.values()].find((att) => detectMediaType(att));
    if (!attachment) {
      await interaction.reply({ content: 'No supported attachment found on that message.', ephemeral: true });
      return;
    }
    const slowPercent = CONTEXT_SLOW_COMMANDS[interaction.commandName] ?? null;
    await handleProcessing(interaction, {
      mediaUrl: attachment.url,
      mediaType: detectMediaType(attachment),
      slowPercent,
      labelHint: attachment.name || 'attachment',
    });
    return;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === 'bwgif-form') {
    const modal = new ModalBuilder().setCustomId('bwgif-modal').setTitle('B/W Convert');
    const urlInput = new TextInputBuilder()
      .setCustomId('media-url')
      .setLabel('Media URL (GIF/MP4/M4S/MOV/WebP)')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('Paste a URL. For attachments, use /bwgif or the message menu.')
      .setRequired(true);
    const slowInput = new TextInputBuilder()
      .setCustomId('slow-flag')
      .setLabel('Slow by 25/35/45/50%? (optional)')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('25, 35, 45, or 50 (leave blank for normal speed)')
      .setRequired(false);
    modal.addComponents(
      new ActionRowBuilder().addComponents(urlInput),
      new ActionRowBuilder().addComponents(slowInput),
    );
    await interaction.showModal(modal);
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === 'bwgif-modal') {
    const url = interaction.fields.getTextInputValue('media-url').trim();
    if (!isAllowedMediaUrl(url)) {
      await interaction.reply({ content: 'Use an HTTPS URL from an allowed media host.', ephemeral: true });
      return;
    }
    const slowRaw = interaction.fields.getTextInputValue('slow-flag');
    const { slowPercent, invalid } = parseSlowPercentInput(slowRaw);
    if (invalid) {
      await interaction.reply({
        content: 'Slow percentage must be 25, 35, 45, or 50 (or leave it blank).',
        ephemeral: true,
      });
      return;
    }
    const contentType = await fetchContentType(url);
    const mediaType = detectMediaTypeFromUrl(url, contentType);
    if (!mediaType) {
      await interaction.reply({
        content: 'Unsupported URL or file type. Please provide a GIF, MP4/M4S/MOV, or WebP URL.',
        ephemeral: true,
      });
      return;
    }
    await handleProcessing(interaction, { mediaUrl: url, mediaType, slowPercent, labelHint: url });
    return;
  }

  if (!interaction.isChatInputCommand() || interaction.commandName !== 'bwgif') return;

  const mediaAttachment = interaction.options.getAttachment('media');
  const urlOption = interaction.options.getString('url')?.trim();
  const slowPercentOption = interaction.options.getInteger('slow-percent');
  const slowPercent = slowPercentOption ?? (interaction.options.getBoolean('slow') ? 25 : null);

  let mediaUrl = null;
  let mediaType = null;
  let labelHint = '';

  if (mediaAttachment) {
    mediaType = detectMediaType(mediaAttachment);
    mediaUrl = mediaAttachment.url;
    labelHint = mediaAttachment.name || 'attachment';
  }

  if (!mediaType && urlOption) {
    if (!isAllowedMediaUrl(urlOption)) {
      await interaction.reply({ content: 'Use an HTTPS URL from an allowed media host.', ephemeral: true });
      return;
    }
    const contentType = await fetchContentType(urlOption);
    mediaType = detectMediaTypeFromUrl(urlOption, contentType);
    mediaUrl = urlOption;
    labelHint = urlOption;
  }

  if (!mediaType && interaction.options.getString('url')) {
    // If URL provided but type still unknown, bail early to avoid downloading junk.
    await interaction.reply({
      content: 'Unsupported URL or file type. Please provide a GIF, MP4/M4S/MOV, or WebP URL.',
      ephemeral: true,
    });
    return;
  }

  if (!mediaType) {
    await interaction.reply({
      content: 'Please attach a GIF, MP4/M4S/MOV, or WebP file, or provide a direct URL.',
      ephemeral: true,
    });
    return;
  }

  await handleProcessing(interaction, { mediaUrl, mediaType, slowPercent, labelHint });
});

async function handleProcessing(interaction, { mediaUrl, mediaType, slowPercent, labelHint }) {
  try {
    await interaction.deferReply();
  } catch (err) {
    if (err.code === 10062) {
      console.warn('Interaction expired before deferReply could be sent.');
      return;
    }
    throw err;
  }

  try {
    const resultPath = await processMedia(mediaUrl, mediaType, slowPercent);
    const label =
      mediaType === 'webp'
        ? 'WEBP (exported as GIF)'
        : mediaType === 'm4s'
        ? 'M4S (exported as MP4)'
        : mediaType.toUpperCase();
    const description = slowPercent
      ? `Greyscale applied and slowed by ${slowPercent}% (${label}).`
      : `Greyscale applied (${label}).`;
    try {
      await interaction.editReply({
        content: description,
        files: [resultPath],
      });
    } catch (err) {
      if (err.code === 10062) {
        console.warn('Interaction expired before editReply could be sent.');
        return;
      }
      throw err;
    }
  } catch (err) {
    console.error('Failed to process media:', err.code || err.name);
    let message;
    if (err.message && err.message.includes('WEBP_DECODE_FAILED')) {
      message =
        'This WebP could not be decoded even after retrying; it may be malformed or use unsupported chunks. Please re-upload it as GIF or MP4.';
    } else if (err.message && err.message.includes('ffmpeg')) {
      message = 'Processing failed. Check that FFmpeg is installed and can decode the input.';
    } else {
      message = 'Something went wrong while processing the file.';
    }
    if (interaction.deferred || interaction.replied) {
      try {
        await interaction.editReply({ content: message });
      } catch (editErr) {
        if (editErr.code === 10062) {
          console.warn('Interaction expired before error reply could be sent.');
          return;
        }
        throw editErr;
      }
    } else {
      try {
        await interaction.reply({ content: message, ephemeral: true });
      } catch (replyErr) {
        if (replyErr.code === 10062) {
          console.warn('Interaction expired before error reply could be sent.');
          return;
        }
        throw replyErr;
      }
    }
  }
}

if (require.main === module) {
  if (!TOKEN || !CLIENT_ID || !GUILD_ID) {
    console.error('Set DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID before starting the bot.');
    process.exitCode = 1;
  } else {
    client.login(TOKEN).catch((error) => {
      console.error('Discord login failed:', error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { generatePalette, remapGif, processVideo };
