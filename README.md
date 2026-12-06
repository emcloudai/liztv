# LizTV

Live TV app for a VIDAA TV.

- `config.json`: which countries to include. Add country codes (e.g. "IN", "LK", "GB") to `countries`.
- `.github/workflows/update.yml`: every 6 hours GitHub downloads the playlists, tests every stream
  and saves only working links to `public/channels.json` (Maldivian channels are always kept,
  because some only work from inside the Maldives).
- `worker/`: the TV app (Cloudflare Worker). It reads `public/channels.json`, and automatically
  tries each channel's backup links if one fails.

To force an update now: GitHub, then Actions, then "Update channels", then "Run workflow".
