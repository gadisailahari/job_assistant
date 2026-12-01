# Job Assistant

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Fastify](https://img.shields.io/badge/Fastify-000?logo=fastify&logoColor=white) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white) ![Chrome MV3](https://img.shields.io/badge/Chrome%20Extension-MV3-4285F4?logo=googlechrome&logoColor=white) ![CI](https://github.com/gadisailahari/job_assistant/actions/workflows/ci.yml/badge.svg)

A personal, self-hosted AI job-application assistant (like Jobright / Simplify, but yours).

**At a glance**
- **Full-stack TypeScript:** Fastify API + scheduled worker on Railway, PostgreSQL, and a Manifest V3 Chrome extension built with WXT.
- **Multi-provider LLM layer:** Claude, Groq, Gemini or OpenRouter, with a cheap "fast" model for scoring and a stronger "smart" model for writing.
- **Grounded generation:** the AI may only reword and reorder the real resume; missing facts come back as `[NEEDS YOUR INPUT]` instead of being invented.
- **Human in the loop by design:** it drafts and autofills, but never submits an application.
- **CI:** GitHub Actions builds the server and the extension and publishes the extension zip on every push.

- **Daily job search**: pulls new openings from LinkedIn, Indeed, Dice and Glassdoor (via JSearch / Google for Jobs) and from companies you watch (Greenhouse, Lever and Ashby public APIs), filters them by your target titles and locations, scores fit with Claude, and sends strong matches to Telegram.
- **Web dashboard** at `https://<your-domain>/app` (phone or laptop): match feed with fit scores, Approve & tailor / Skip, application tracker with status, PDFs, notes and follow-up reminders, profile editor.
- **Chrome extension** (side panel) on any job page:
  - **Analyze fit**: a score out of 10, what matches, and what's missing
  - **Tailor**: a resume and cover letter rewritten for that job, as PDFs
  - **Draft answers** to the form's free-text questions
  - **Autofill**: fills your contact details and answers, and attaches the PDFs. It **never clicks Submit**.
  - **Mark as applied**: logs the date and sets a follow-up 7 days later
  - **Watch company**: adds that company to the daily search in one click

```
job-assistant/
├── server/      Fastify API + daily worker (deploys to Railway)
├── extension/   Chrome extension (WXT, Manifest V3)
└── .github/     CI: builds both, uploads the extension zip
```

## What you need

| Thing | Where | Cost |
| --- | --- | --- |
| GitHub repo | github.com | free |
| Railway project (API + Postgres + cron) | railway.com | about $5–20/mo |
| AI key: Groq (free) or Anthropic (paid, best writing) | console.groq.com / console.anthropic.com | $0 – a few $/mo |
| WhatsApp (CallMeBot) or Telegram alerts, optional | callmebot.com / @BotFather | free |
| Chrome | your computer | free |

## 1. Push to GitHub

```bash
cd job-assistant
git init && git add . && git commit -m "Initial commit"
gh repo create job-assistant --private --source=. --push   # or create the repo on github.com and push
```

## 2. Deploy on Railway

1. **New Project → Deploy from GitHub repo →** pick `job-assistant`.
2. In the service's **Settings → Source**, set **Root Directory** to `/server`. Railway builds with `npm run build` and starts with `npm start` (the default). Optionally set **Settings → Deploy → Healthcheck Path** to `/health`.
3. **+ New → Database → PostgreSQL**.
4. In the API service's **Variables** tab, add:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - AI: `AI_PROVIDER=groq` + `GROQ_API_KEY` (free), or `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`.
     Mix them with `AI_PROVIDER_FAST=groq` and `AI_PROVIDER_SMART=anthropic` (free scoring, Claude writing).
     Gemini (`GEMINI_API_KEY`) and OpenRouter (`OPENROUTER_API_KEY`) work too. `GET /ai` shows what's in use.
   - `APP_API_KEY` = a long random string (`openssl rand -hex 32`), used by the Chrome extension
   - `DASHBOARD_USER` / `DASHBOARD_PASSWORD` = your sign-in for the web dashboard at `/app`
   - optional: `APIFY_TOKEN` (or `RAPIDAPI_KEY`) for JSearch: LinkedIn / Indeed / Dice
   - optional alerts: `WHATSAPP_PHONE` + `CALLMEBOT_APIKEY` (WhatsApp), or `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, `MODEL_FAST`, `MODEL_SMART`
5. **Settings → Networking → Generate Domain**. Check that `https://<domain>/health` returns `{"ok":true}`.
6. **Daily search (cron):** add a second service from the same repo (**+ New → GitHub Repo**) with:
   - Root Directory `/server`
   - Custom Start Command `npm run worker`
   - **Cron Schedule** `0 13 * * *` (13:00 UTC = 7am Central)
   - the same variables (you can copy them, or use shared variables)
   - under **Deploy**, clear the Healthcheck Path (the worker runs once and exits, it doesn't serve `/health`)

Every push to `main` redeploys automatically.

## 3. Install the Chrome extension

```bash
cd extension
npm install
npm run build          # output: extension/.output/chrome-mv3
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick `extension/.output/chrome-mv3`.
3. The settings page opens. Enter your Railway URL and `APP_API_KEY`, then click **Save & test connection**.
4. Fill in your **profile JSON** (name, contact info, target titles, locations, salary floor, dealbreakers) and paste your **master resume** in markdown. Save.
5. Pin the extension. Clicking its icon opens the side panel.

No download? Every CI run uploads a ready-made extension zip under the GitHub **Actions** tab. Unzip it and use Load unpacked on the folder.

For live reload while you develop, use `npm run dev`.

## 4. Daily use

1. Open a Greenhouse, Lever or Ashby job page and click **Watch … for new jobs** to add the company to the daily search. You can also add companies in Settings: the board token is the part after `boards.greenhouse.io/`, `jobs.lever.co/` or `jobs.ashbyhq.com/`.
2. Each morning, strong matches (7+) arrive in Telegram and under **New matches** in the side panel.
3. On a job you like: **Analyze fit → Tailor → open the application form → Draft answers → Autofill**. Review everything, then submit it yourself, then click **Mark as applied**.

Works on any site for analyzing and tailoring. Autofill works best on Greenhouse, Lever and Ashby. On Workday and other complex forms it fills what it can recognize.

## API (all routes need the `x-api-key` header except `/health`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET/PUT | `/profile` | `{ data, resume_md }` |
| GET/POST/DELETE | `/companies` | watched job boards |
| GET | `/jobs?minScore=7&status=new` | matches found by the worker |
| POST | `/analyze` | `{url,title,company,location,description}` → fit score |
| POST | `/jobs/:id/apply` | tailored resume + cover letter → application |
| GET/PATCH | `/applications/:id` | status: To apply, Applied, Interviewing, Offer, Rejected, Withdrawn |
| POST | `/applications/:id/answers` | `{questions:[...]}` → drafted answers |
| GET | `/applications/:id/resume.pdf`, `/cover-letter.pdf` | PDFs |

## Local development

```bash
cd server
cp .env.example .env      # fill in values; needs a local Postgres
npm install
npm run dev               # API on http://localhost:3000
npm run worker:dev        # run the daily search once
```

## Ground rules built in

- The AI is told never to invent experience, titles, dates or numbers. It only rewords and reorders your real resume. When a required fact is missing, it writes `[NEEDS YOUR INPUT]`.
- Nothing is ever submitted automatically. Auto-submitting gets accounts flagged on LinkedIn and Workday, and mistakes go out under your name.
- The job sources are official public APIs. Scraping LinkedIn or Indeed breaks their terms of service and isn't included.

## Ideas for later

- Pull your tracker into a dashboard (Next.js on Railway)
- More sources: Adzuna or JSearch APIs, Workable or SmartRecruiters boards
- Follow-up reminder emails (Resend) for applications past their follow-up date
- Interview prep endpoint using the job and your resume
