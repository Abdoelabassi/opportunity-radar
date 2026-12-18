# Opportunity Radar

A self-updating tracker of postdoc, PhD, master's, fellowship and job openings in physics, data science/AI and teaching, built with Astro and hosted on GitHub Pages.

## How it works

- A GitHub Actions workflow (`.github/workflows/deploy.yml`) runs every 30 minutes, on every push, and on demand from the Actions tab.
- `scripts/fetch.mjs` pulls each source in `sources.json`, classifies each record (postdoc / PhD / master's / fellowship / job / internship; physics / data / teaching), removes duplicates and expired deadlines, and writes `public/data/opportunities.json`.
- If a source fails, its last good results are kept, and the failure shows under "Sources & status" on the page.
- While the page is open, INSPIRE is re-checked every 2 minutes and the server data every 5 minutes. Items that appeared since your last visit get a NEW badge. Saved items (★) and filters are kept in your browser.

## Adding a source

Add an entry to `sources.json`. Supported `kind`s: `inspire`, `rss` (any RSS/Atom feed), `remotive`, `arbeitnow`, `remoteok`, `himalayas`, `greenhouse` (any company's Greenhouse board: `https://boards-api.greenhouse.io/v1/boards/<company>/jobs`). Set `"filter": true` for general job boards so only data/ML/physics/teaching roles are kept.

Hand-picked fellowships with known deadlines live in `src/data/curated.json`.

## Local use

```bash
npm install
npm run fetch:test   # offline test with fixtures
npm run dev
```

## Rent alert (Rabat, Salé, Temara)

`scripts/rent-alert.mjs` runs every 10 minutes from `.github/workflows/rent-alert.yml`. It reads Mubawab and MarocAnnonces (Avito blocks GitHub's servers), keeps rooms, studios and 1–2 bedroom flats between 700 and 3000 DH, and sends each new listing to your WhatsApp through CallMeBot and/or Telegram (secrets `TELEGRAM_BOT_TOKEN`, optional `TELEGRAM_CHAT_ID`; otherwise send /start to the bot). Listings already seen are kept in the `rent-state` branch.

Setup: get a CallMeBot key (see callmebot.com, "Free API WhatsApp"), then add two repository secrets, `CALLMEBOT_PHONE` (e.g. +2126XXXXXXXX) and `CALLMEBOT_APIKEY`. Change the price range in the workflow (`RENT_MIN`, `RENT_MAX`).
