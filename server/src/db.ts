import pg from "pg";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined,
});

const SCHEMA = `
create table if not exists profile (
  id int primary key default 1 check (id = 1),
  data jsonb not null default '{}'::jsonb,
  resume_md text not null default '',
  updated_at timestamptz not null default now()
);
insert into profile (id) values (1) on conflict do nothing;

create table if not exists companies (
  id serial primary key,
  name text not null,
  ats text not null check (ats in ('greenhouse','lever','ashby')),
  board_token text not null,
  created_at timestamptz not null default now(),
  unique (ats, board_token)
);

create table if not exists jobs (
  id serial primary key,
  source text not null,
  external_id text not null,
  company text,
  title text,
  location text,
  url text,
  description text,
  salary text,
  posted_at timestamptz,
  fit_score int,
  fit_summary text,
  fit_details jsonb,
  status text not null default 'new',
  created_at timestamptz not null default now(),
  unique (source, external_id)
);
create index if not exists jobs_score_idx on jobs (fit_score desc nulls last);

create table if not exists meta (
  key text primary key,
  value text not null
);

create table if not exists applications (
  id serial primary key,
  job_id int references jobs(id) on delete set null,
  company text,
  title text,
  url text,
  status text not null default 'To apply',
  resume_md text,
  cover_letter text,
  answers jsonb,
  applied_at date,
  follow_up_by date,
  notes text,
  created_at timestamptz not null default now()
);

alter table applications add column if not exists ats_score int;
alter table applications add column if not exists review jsonb;
`;

export async function migrate() {
  await pool.query(SCHEMA);
}
