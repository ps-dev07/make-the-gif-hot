const DISCORD_MEDIA_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net'];

const allowedHosts = new Set([
  ...DISCORD_MEDIA_HOSTS,
  ...(process.env.MEDIA_ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean),
]);

function isAllowedMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && allowedHosts.has(url.hostname);
  } catch {
    return false;
  }
}

module.exports = { isAllowedMediaUrl };
