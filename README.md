# MakeTheGifHot

MakeTheGifHot converts GIF, MP4, M4S, MOV, and WebP media to grayscale in Discord. It can also reduce playback speed by 25%, 35%, 45%, or 50%.

## Run the bot

1. Install Node.js 24 or newer and [FFmpeg](https://ffmpeg.org/download.html). Check that `ffmpeg -version` works in your terminal, or set `FFMPEG_PATH` to the executable.
2. Create an app in the [Discord Developer Portal](https://discord.com/developers/applications). Install it in a test server with the `bot` and `applications.commands` scopes. Give it **View Channels**, **Send Messages**, and **Attach Files** where you plan to use it.
3. Run `npm ci` and `cp .env.example .env` in the repository. Set `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` (your application ID), and `DISCORD_GUILD_ID` (your server ID). Enable Developer Mode in Discord to copy the server ID.
4. Run `npm start`. The bot registers its commands in the configured server. Use a dedicated Discord application because registration replaces its commands for that server.

## Convert media

- Use `/bwgif` with an attachment or an allowed HTTPS media URL. Use `slow-percent` to pick a speed, or `slow` for the 25% preset.
- Use `/bwgif-form` to enter a URL in a form. For media already in Discord, use the message menu under **Apps** and select **Convert video to BandW** or one of its slow presets.
- Direct URLs accept Discord media hosts by default. Add trusted HTTPS media hostnames to `MEDIA_ALLOWED_HOSTS` if you need another source. Use links that point directly to the file.
- GIF and WebP export as GIF. Video exports as MP4. The bot removes audio when it slows a video down.

For Docker, create the same `.env`, leave `FFMPEG_PATH` unset, then run:

```sh
docker build -t make-the-gif-hot .
docker run --rm --env-file .env make-the-gif-hot
```

`MAX_DIM`, `GIF_FPS`, and `MP4_FPS` control the output size and frame rate.

## License

This repository uses the [MIT License](LICENSE). FFmpeg is installed separately or obtained from Debian by the Docker build.
