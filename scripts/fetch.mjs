// Pulls standings and weekly scores from ESPN Fantasy Football and writes
// site/data/<leagueId>.json for the bracket page.
//
// Private leagues need two cookies from a logged-in browser, passed as
// environment variables ESPN_S2 and SWID (GitHub repo secrets in the workflow).
// Public leagues need nothing.
import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const cfg = JSON.parse(await fs.readFile(path.join(root, "config.json"), "utf8"));
const now = new Date();
const season = cfg.season || (now.getUTCMonth() < 3 ? now.getUTCFullYear() - 1 : now.getUTCFullYear());
const outDir = path.join(root, "site", "data");
await fs.mkdir(outDir, { recursive: true });

const headers = { "User-Agent": "Mozilla/5.0 (fantasy losers bracket)", Accept: "application/json" };
const s2 = (process.env.ESPN_S2 || "").trim();
let swid = (process.env.SWID || "").trim();
if (swid && !swid.startsWith("{")) swid = `{${swid}}`;
if (s2 && swid) headers.Cookie = `espn_s2=${s2}; SWID=${swid}`;

const BASE = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${season}/segments/0/leagues/`;
const BENCH = new Set([20, 21]); // bench, IR

async function espn(id, query, mockName) {
  if (process.env.ESPN_MOCK) {
    return JSON.parse(await fs.readFile(path.join(process.env.ESPN_MOCK, mockName), "utf8"));
  }
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(BASE + id + "?" + query, { headers, redirect: "follow" });
      const text = await r.text();
      if (r.status === 401 || r.status === 403) {
        throw Object.assign(new Error(
          `ESPN refused league ${id} (HTTP ${r.status}). It is probably private: add the ESPN_S2 and SWID secrets, or check they are current.`
        ), { fatal: true });
      }
      if (r.status === 404) throw Object.assign(new Error(`ESPN has no league ${id} for season ${season} (HTTP 404).`), { fatal: true });
      if (!r.ok) throw new Error(`ESPN HTTP ${r.status} for league ${id}`);
      try { return JSON.parse(text); }
      catch { throw Object.assign(new Error(`ESPN sent a non-JSON page for league ${id}; this usually means the cookies are missing or expired.`), { fatal: true }); }
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
      await new Promise((res) => setTimeout(res, 1500 * attempt));
    }
  }
  throw lastErr;
}

const teamName = (t) =>
  (t.name || [t.location, t.nickname].filter(Boolean).join(" ") || t.abbrev || `Team ${t.id}`).replace(/\s+/g, " ").trim();
const record = (t) => {
  const o = t.record?.overall;
  if (!o) return "";
  return `${o.wins ?? 0}-${o.losses ?? 0}${o.ties ? "-" + o.ties : ""}`;
};

function standings(teams) {
  const seeded = teams.filter((t) => Number(t.playoffSeed) > 0);
  if (seeded.length === teams.length && new Set(seeded.map((t) => t.playoffSeed)).size === teams.length) {
    return [...teams].sort((a, b) => a.playoffSeed - b.playoffSeed);
  }
  // Fallback: win percentage, then points for.
  const pct = (t) => {
    const o = t.record?.overall || {};
    const g = (o.wins || 0) + (o.losses || 0) + (o.ties || 0);
    return g ? ((o.wins || 0) + (o.ties || 0) / 2) / g : 0;
  };
  return [...teams].sort((a, b) => pct(b) - pct(a) || (b.record?.overall?.pointsFor || 0) - (a.record?.overall?.pointsFor || 0));
}

function startersPoints(team, sp) {
  const entries = team?.roster?.entries;
  if (!Array.isArray(entries)) return null;
  let sum = 0;
  for (const e of entries) {
    if (BENCH.has(e.lineupSlotId)) continue;
    const stats = e.playerPoolEntry?.player?.stats || [];
    const s = stats.find((x) => x.scoringPeriodId === sp && x.statSourceId === 0 && (x.statSplitTypeId ?? 1) === 1);
    if (s && typeof s.appliedTotal === "number") sum += s.appliedTotal;
  }
  return Math.round(sum * 100) / 100;
}

async function league(lc) {
  const id = String(lc.id);
  const L = await espn(id, "view=mTeam&view=mSettings&view=mStandings&view=mMatchupScore&view=mScoreboard", `${id}.json`);
  const teams = L.teams || [];
  if (teams.length < 12) throw new Error(`League ${id} has ${teams.length} teams; the bracket needs at least 12.`);
  const sched = L.settings?.scheduleSettings || {};
  const regular = sched.matchupPeriodCount || 14;
  const mpMap = sched.matchupPeriods || {};
  const cur = L.status?.currentMatchupPeriod ?? 0;
  const latestSp = L.status?.latestScoringPeriod ?? 0;
  const weeks = (Array.isArray(lc.weeks) && lc.weeks.length === 3 ? lc.weeks : [regular + 1, regular + 2, regular + 3]).map(Number);
  const forced = new Set((lc.finalWeeks || []).map(Number));

  // Seeds 7-12.
  const order = standings(teams);
  const byId = new Map(teams.map((t) => [t.id, t]));
  const seedTeam = {};
  for (let s = 7; s <= 12; s++) {
    const over = lc.seeds?.[s];
    seedTeam[s] = over != null ? byId.get(Number(over)) : order[s - 1];
    if (!seedTeam[s]) throw new Error(`League ${id}: no team for seed ${s}${over != null ? ` (team id ${over} not found)` : ""}.`);
  }

  const rosterCache = new Map();
  async function rosterAt(sp) {
    if (!rosterCache.has(sp)) rosterCache.set(sp, espn(id, `view=mRoster&scoringPeriodId=${sp}`, `${id}-roster-${sp}.json`));
    return rosterCache.get(sp);
  }

  const weekInfo = [];
  const pts = {};
  for (let s = 7; s <= 12; s++) pts[s] = [null, null, null];

  for (let i = 0; i < 3; i++) {
    const mp = weeks[i];
    const sps = (mpMap[mp] || [mp]).map(Number);
    const lastSp = Math.max(...sps);
    let status = "up";
    if (forced.has(mp) || cur > mp || latestSp > lastSp) status = "final";
    else if (cur === mp) status = "live";
    weekInfo.push({ mp, label: `Week ${sps[0]}${sps.length > 1 ? "–" + lastSp : ""}`, status });
    if (status === "up") continue;

    for (let s = 7; s <= 12; s++) {
      const tid = seedTeam[s].id;
      const m = (L.schedule || []).find(
        (x) => x.matchupPeriodId === mp && (x.home?.teamId === tid || x.away?.teamId === tid)
      );
      if (m) {
        const side = m.home?.teamId === tid ? m.home : m.away;
        const v = status === "final" ? side.totalPoints ?? side.totalPointsLive : side.totalPointsLive ?? side.totalPoints;
        if (typeof v === "number") { pts[s][i] = Math.round(v * 100) / 100; continue; }
      }
      // No ESPN matchup that week (non-playoff teams with no consolation games):
      // add up the team's starters from its lineup.
      let total = 0, any = false;
      for (const sp of sps) {
        if (sp > latestSp && latestSp) continue;
        const R = await rosterAt(sp);
        const t = (R.teams || []).find((x) => x.id === tid);
        const v = startersPoints(t, sp);
        if (v != null) { total += v; any = true; }
      }
      pts[s][i] = any ? Math.round(total * 100) / 100 : 0;
    }
  }

  const seeds = {};
  for (let s = 7; s <= 12; s++) {
    const t = seedTeam[s];
    seeds[s] = { name: teamName(t), abbrev: t.abbrev || "", record: record(t) };
  }
  return { id, name: L.settings?.name || `League ${id}`, season, checked: now.toISOString(), weeks: weekInfo, seeds, pts };
}

const index = [];
let failures = 0;
for (const lc of cfg.leagues) {
  const id = String(lc.id);
  const file = path.join(outDir, `${id}.json`);
  try {
    const data = await league(lc);
    await fs.writeFile(file, JSON.stringify(data, null, 1));
    index.push({ id, name: data.name });
    console.log(`League ${id} (${data.name}): weeks ${data.weeks.map((w) => `${w.label} ${w.status}`).join(", ")}`);
    for (let s = 7; s <= 12; s++) console.log(`  #${s} ${data.seeds[s].name} (${data.seeds[s].record}) ${data.pts[s].map((p) => p ?? "-").join(" / ")}`);
  } catch (e) {
    failures++;
    console.error(`::error::${e.message}`);
    // Keep the page up: write an error record unless good data already exists.
    let old = null;
    try { old = JSON.parse(await fs.readFile(file, "utf8")); } catch {}
    if (old && old.seeds) { old.error = e.message; await fs.writeFile(file, JSON.stringify(old, null, 1)); index.push({ id, name: old.name }); }
    else { await fs.writeFile(file, JSON.stringify({ id, name: `League ${id}`, season, checked: now.toISOString(), error: e.message }, null, 1)); index.push({ id, name: `League ${id}` }); }
  }
}
await fs.writeFile(path.join(outDir, "index.json"), JSON.stringify(index, null, 1));
if (failures === cfg.leagues.length) process.exitCode = 1;
