<h1 align="center">Cachet 🎖️</h1>

<p align="center">Certificates worth keeping, for <b>college events</b>. Upload a design and a CSV, and everyone gets theirs <b>by email</b> 💌</p>

<div align="center">

[![Pull requests welcome](https://img.shields.io/badge/PRs-welcome-1a7f37?style=for-the-badge&logo=github&logoColor=white)](https://github.com/apneduniya/cachet/pulls)
[![Next.js](https://img.shields.io/badge/Next.js-16-111114?style=for-the-badge&logo=nextdotjs&logoColor=white)](src)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](src)
[![Postgres](https://img.shields.io/badge/Postgres-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](drizzle)
[![MIT licence](https://img.shields.io/badge/Licence-MIT-E8590C?style=for-the-badge)](LICENSE)

</div>

<p align="center">
  <a href="#-quick-start"><img src=".github/assets/certificate.webp" alt="A finished certificate of participation with the participant's name on it" width="1000"></a>
</p>

<p align="center"><i>A real PDF out of Cachet, made with the demo event below.</i></p>

## 🎥 DEMO

An event is one page, top to bottom: design, people, test, send.

<p align="center"><img src=".github/assets/event.webp" alt="The event page: certificate template, participants, dry run, generate and delivery status" width="620"></p>

## 📙 Features

- 🖼️ **Any design**: upload an image, click where the name goes.
- 📋 **A CSV is enough**: messy rows are caught and explained before anything is sent.
- 🧪 **Dry run first**: three samples come to you. Nobody else gets an email until you approve.
- 📬 **Never sends twice**: the queue respects your mail provider's daily limit and can be re-run safely.
- 🔎 **Verify page**: anyone can check a certificate by its ID.
- 📚 **Album**: students sign in with an email link and see what they've claimed.
- 👥 **Many clubs, one install**: each has its own members and events.

> 🎓 **The one rule:** a certificate must stay valid even if this app disappears. The issuer, event, name and date are stored inside the PDF itself.

## 🧠 How it works

```mermaid
flowchart LR
    A[Design + CSV] --> B[Check every row]
    B --> C[Dry run: 3 samples]
    C -->|You approve| D[Make the PDFs]
    D --> E[Send queue]
    E --> F[Student's inbox]
    F --> G[Album and verify page]
```

## 🚀 Quick Start

**You need:** [Bun](https://bun.sh) and Docker. No mail or storage accounts: on your laptop, emails and files are saved to `.local/`.

1. Clone and install.

```bash
git clone https://github.com/apneduniya/cachet.git
cd cachet
bun install
docker compose up -d
cp .env.example .env.local
```

2. In `.env.local`, set `SESSION_SECRET` to any long random text and `ORGANIZER_ALLOWLIST` to your email.

3. Set up the database, add a demo event and start.

```bash
bun run db:migrate
bun scripts/seed-dev.ts
bun run dev
```

4. Open http://localhost:3000 and sign in with that email. The sign-in link lands in `.local/emails/`.

Send what's queued with `bun run send`, and run the tests with `bun run test`.

## 🗂 Project layout

| Path | What's inside |
|---|---|
| [`src/app`](src/app) | Pages and API routes |
| [`src/lib`](src/lib) | CSV checks, PDFs, mail, storage, sign-in and the send queue |
| [`scripts`](scripts) | The send worker and the demo data |
| [`docs`](docs) | [The idea](docs/idea-routing-brief.md) and [what already existed](docs/prior-art.md) |
| [`HANDOVER.md`](HANDOVER.md) | How to run it for real, and hand it to the next batch |

## 🛣 Roadmap

- 🏅 Collectible stamps for winners, speakers and volunteers
- 🌐 A public album, only if the student turns it on
- 🔤 Names in Bangla, Devanagari and other scripts (skipped and reported for now)

## 🤗 Contributing

1. Fork the repository.
2. Create a new branch: `git checkout -b feature-name`.
3. Make your changes, and run `bun run test`.
4. Push your branch: `git push origin feature-name`.
5. Create a pull request.

## 🧾 License

[MIT](LICENSE) for the code. The login page artwork and animation, and the skills in `.agents` and `.claude`, belong to their own authors and aren't covered by it.

<p align="center">Made with ❤️ by <a href="https://thatsmeadarsh.com">Adarsh Gupta</a></p>
