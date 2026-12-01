// Daily job search. Run as a Railway cron service: `npm run worker`.
import { scoreFit } from "./ai.js";
import { migrate, pool } from "./db.js";
import { notifyAll } from "./notify.js";
import { fetchBoard, type Ats } from "./sources/index.js";
import { jsearch, jsearchEnabled, jsearchQueries } from "./sources/jsearch.js";
import { getProfile, matchesTargets, saveFit, upsertJob } from "./store.js";

const MAX_SCORE = Number(process.env.MAX_SCORE_PER_RUN ?? 60);
const MIN_NOTIFY = Number(process.env.MIN_NOTIFY_SCORE ?? 7);

async function main() {
  await migrate();
  const profile = await getProfile();
  if (process.env.NOTIFY_TEST === "true") {
    console.log("NOTIFY_TEST: sending a test alert");
    await notifyAll("✅ Job Assistant test: WhatsApp alerts are working.");
  }
  if (!profile.resume_md.trim()) {
    console.log("No resume in profile yet; set it in the extension options first.");
    await notifyAll("Job Assistant: no resume saved in your profile yet, so no jobs were searched.");
    return;
  }
  const { rows: companies } = await pool.query<{ name: string; ats: Ats; board_token: string }>(
    "select name, ats, board_token from companies order by name",
  );
  console.log(`Checking ${companies.length} companies`);

  const fresh: number[] = [];
  for (const c of companies) {
    try {
      const jobs = await fetchBoard(c.ats, c.board_token, c.name);
      let n = 0;
      for (const j of jobs) {
        if (!matchesTargets(profile, j.title, j.location)) continue;
        const { id, isNew } = await upsertJob(j);
        if (isNew) {
          fresh.push(id);
          n++;
        }
      }
      console.log(`${c.name}: ${jobs.length} open, ${n} new matching`);
    } catch (e) {
      console.error(`${c.name} failed:`, (e as Error).message);
    }
  }

  // LinkedIn / Indeed / Dice / Glassdoor via JSearch (Google for Jobs).
  // Runs at most once every 20 hours so test runs don't burn the free 200 requests/month.
  let searched = 0;
  if (jsearchEnabled()) {
    const { rows: last } = await pool.query("select value from meta where key = 'jsearch_last_run'");
    const hoursSince = last[0] ? (Date.now() - Date.parse(last[0].value)) / 3.6e6 : Infinity;
    if (hoursSince < 20 && process.env.JSEARCH_FORCE !== "true") {
      console.log(`JSearch: skipped (last run ${hoursSince.toFixed(1)}h ago; runs once a day)`);
    } else {
      await pool.query(
        "insert into meta (key, value) values ('jsearch_last_run', $1) on conflict (key) do update set value = excluded.value",
        [new Date().toISOString()],
      );
      for (const q of jsearchQueries(profile)) {
        try {
          const jobs = await jsearch(q.query, q.remote);
          searched++;
          let n = 0;
          for (const j of jobs) {
            if (!matchesTargets(profile, j.title, j.location)) continue;
            const { id, isNew } = await upsertJob(j);
            if (isNew) {
              fresh.push(id);
              n++;
            }
          }
          console.log(`JSearch "${q.query}": ${jobs.length} results, ${n} new matching`);
        } catch (e) {
          console.error(`JSearch "${q.query}" failed:`, (e as Error).message);
        }
      }
    }
  } else {
    console.log("JSearch: off (set APIFY_TOKEN or RAPIDAPI_KEY to search LinkedIn, Indeed and Dice)");
  }

  // Score new jobs (plus any older unscored ones), capped to control API cost.
  const { rows: toScore } = await pool.query(
    "select * from jobs where fit_score is null order by created_at desc limit $1",
    [MAX_SCORE],
  );
  for (const job of toScore) {
    try {
      const fit = await scoreFit(profile, job);
      await saveFit(job.id, fit);
    } catch (e) {
      console.error(`Scoring job ${job.id} failed:`, (e as Error).message);
    }
  }

  const { rows: top } = await pool.query(
    `select company, title, location, url, fit_score, fit_summary from jobs
     where id = any($1) and fit_score >= $2 and status <> 'skipped' order by fit_score desc`,
    [fresh, MIN_NOTIFY],
  );
  console.log(`${fresh.length} new jobs, ${top.length} strong matches`);
  if (top.length) {
    await notifyAll(
      `🎯 ${top.length} new job matches\n\n` +
        top
          .map((j) => `${j.fit_score}/10 · ${j.title} @ ${j.company}\n${j.location ?? ""}\n${j.fit_summary}\n${j.url}`)
          .join("\n\n"),
    );
  } else if (process.env.NOTIFY_WHEN_EMPTY !== "false") {
    // A short daily "I ran" note, so you know alerts work. Set NOTIFY_WHEN_EMPTY=false to silence it.
    await notifyAll(
      `Job Assistant: checked ${companies.length} companies and ${searched} LinkedIn/Indeed/Dice searches. ${fresh.length} new matching jobs, none scored ${MIN_NOTIFY}+ today.`,
    );
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
