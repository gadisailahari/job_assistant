# 🌙 Luna

**A personal AI job assistant that finds openings, scores the fit, tailors your resume and fills in the form. You always click Submit.**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-000000?logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-MV3-4285F4)
![Claude](https://img.shields.io/badge/Claude-D97757)
![Railway](https://img.shields.io/badge/Railway-0B0D0E?logo=railway&logoColor=white)

## Architecture

```mermaid
flowchart TD
    J["🔎 Job sources<br/>job search API and company boards"] --> W["Daily worker<br/>finds and filters new jobs"]
    W --> F["AI fit score<br/>out of 10"]
    F --> DB[("PostgreSQL")]
    F --> A["🔔 Telegram or WhatsApp alert"]
    DB <--> API["Fastify API"]
    API <--> D["Web dashboard<br/>approve, skip, track"]
    API <--> X["Chrome extension<br/>analyze and autofill"]
    API --> T["AI tailoring<br/>resume and cover letter"]
    T --> R["Recruiter-style review<br/>and keyword check"]
    R --> PDF["📄 PDFs"]
    PDF --> X
    X --> S["✅ You review and submit"]

    classDef user fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef ai fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef out fill:#dcfce7,stroke:#16a34a,color:#14532d
    class D,X,API,W user
    class F,T,R ai
    class J,DB data
    class A,PDF,S out
```

## What it does

- **Searches every day** and sends strong matches to your phone
- **Scores each job** and shows what matches and what is missing
- **Tailors a resume and cover letter** for the jobs you choose
- **Autofills applications** from a Chrome side panel
- **Tracks everything**, including follow-up reminders

## Engineering highlights

| Decision | Why it matters |
|---|---|
| Never submits on its own | The person stays in control of every application |
| Told to use only facts from your resume | Missing details are flagged for you, not made up |
| Works with Claude, Groq, Gemini or OpenRouter | Switch providers with a setting, not a rewrite |
| Low-cost model for scoring, stronger model for writing | Spends money only where quality shows |
| CI builds the server and extension on every push | Broken builds are caught early |

📄 **[Setup, API and deployment](docs/SETUP.md)**
