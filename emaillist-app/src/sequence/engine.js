"use strict";

const crypto = require("crypto");
const { pool } = require("../db");
const { sendEmail, configStatus } = require("../emailProvider");
const { WAT_OFFSET_MIN } = require("../live/config");
const { sequenceConfig } = require("./config");
const { loadSteps, loadBroadcasts } = require("./content");
const { render } = require("./render");
const { mask, maskIn } = require("../live/mask");

const { FREE_SEGMENT } = require("./free");

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MAX_ATTEMPTS = 3;
const STALE_PENDING_MS = 15 * MIN;
const SEND_GAP_MS = 550;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Midnight (WAT) at the start of a YYYY-MM-DD date, as a UTC timestamp.
function watMidnightMs(dateKey) {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  return Date.UTC(y, m - 1, d) - WAT_OFFSET_MIN * MIN;
}

// Start of the current WAT calendar day.
function watDayStartMs(nowMs) {
  const shifted = nowMs + WAT_OFFSET_MIN * MIN;
  return Math.floor(shifted / DAY) * DAY - WAT_OFFSET_MIN * MIN;
}

// Pure: works out which emails are due right now. No database, no clock reads.
//   leads:     [{ email, name, token, anchor: 'YYYY-MM-DD' }]  active contacts who registered for a live; anchor = their first live's Friday
//   purchases: [{ email, product, atMs }]
//   buyers:    Map(email -> { name, token })                    active contacts, used for the buyer track
//   logs:      [{ email, step, status, attempts, updated_at }]
function plan(nowMs, { leads, purchases, buyers, logs, audience = [], free = [] }, cfg, steps = loadSteps(), broadcasts = loadBroadcasts()) {
  const logBy = new Map(logs.map((l) => [`${l.email}|${l.step}`, l]));
  const bought = new Set(purchases.map((p) => p.email));
  const daySteps = steps.filter((s) => s.unit === "day" && (s.track === "lead" || s.track === "long"));
  const firstId = daySteps.slice().sort((a, b) => a.n - b.n)[0].id;
  const wanted = (email) => !cfg.onlyEmail || email === cfg.onlyEmail;

  const retryable = (email, step) => {
    const l = logBy.get(`${email}|${step}`);
    if (!l) return true;
    if (l.status === "sent") return false;
    if (l.attempts >= MAX_ATTEMPTS) return false;
    if (l.status === "pending" && nowMs - new Date(l.updated_at).getTime() < STALE_PENDING_MS) return false;
    return true;
  };

  const jobs = [];
  const freeEmails = new Set(free.map((f) => f.email));

  // Free Blueprint sign-ups. F0 delivers the Blueprint; the later emails count days from the day F0 went out
  // and stop as soon as the person buys anything.
  const freeSteps = steps.filter((s) => s.track === "free");
  const unpaidSteps = steps.filter((s) => s.track === "free-unpaid");
  for (const person of free) {
    if (!wanted(person.email)) continue;
    if (!person.paid) {
      // Has not bought lunch yet, so no Blueprint. Two reminders, then the Bundle (which includes the Blueprint),
      // counted from the sign-up. Everything stops the moment they pay lunch or buy anything.
      if (!cfg.freeRequiresLunch) continue;   // lunch is not required any more: nothing about lunch is sent
      if (bought.has(person.email) || !person.joinedMs) continue;
      for (const step of unpaidSteps) {
        const at = step.unit === "hours"
          ? person.joinedMs + step.n * HOUR
          : watDayStartMs(person.joinedMs) + step.n * DAY + cfg.sendHourWat * HOUR;
        const window = step.unit === "hours" ? Math.min(12, cfg.leadLateHours) : cfg.leadLateHours;   // a missed "2 hours later" reminder is dropped, not sent next day beside the next email
        if (nowMs < at || nowMs >= at + window * HOUR) continue;
        if (!retryable(person.email, step.id)) continue;
        jobs.push({ email: person.email, name: person.name, token: person.token, step, dueMs: at });
      }
      continue;
    }
    const first = logBy.get(`${person.email}|F0`);
    for (const step of freeSteps) {
      let at = nowMs;
      if (step.id !== "F0") {
        if (first?.status !== "sent" || bought.has(person.email)) continue;
        at = watDayStartMs(new Date(first.sent_at).getTime()) + step.n * DAY + cfg.sendHourWat * HOUR;
        if (nowMs < at || nowMs >= at + cfg.leadLateHours * HOUR) continue;
      }
      if (!retryable(person.email, step.id)) continue;
      jobs.push({ email: person.email, name: person.name, token: person.token, step, dueMs: at });
    }
  }

  for (const lead of leads) {
    // Free sign-ups already have the Blueprint, so the live follow-ups (which sell it) skip them.
    if (!wanted(lead.email) || freeEmails.has(lead.email)) continue;
    // Someone only joins the sequence if its first email actually went out. A person whose first email's
    // window passed (for example because the sequence was switched on later) never gets a mid-story email.
    const started = logBy.get(`${lead.email}|${firstId}`)?.status === "sent";
    for (const step of daySteps) {
      const at = watMidnightMs(lead.anchor) + step.n * DAY + cfg.sendHourWat * HOUR;
      if (nowMs < at || nowMs >= at + cfg.leadLateHours * HOUR) continue;
      if (step.id !== firstId && !started) continue;
      if (step.track === "lead" && bought.has(lead.email)) continue;      // buyers leave the sales emails
      if (!retryable(lead.email, step.id)) continue;
      jobs.push({ email: lead.email, name: lead.name, token: lead.token, step, dueMs: at });
    }
  }
  for (const p of purchases) {
    if (!wanted(p.email)) continue;
    const who = buyers.get(p.email);
    if (!who) continue;                                                    // unsubscribed or not on the list
    for (const step of steps.filter((s) => s.track === `buyer-${p.product}`)) {
      const at = p.atMs + step.n * HOUR;
      if (nowMs < at || nowMs >= at + cfg.buyerLateHours * HOUR) continue;
      if (!retryable(p.email, step.id)) continue;
      jobs.push({ email: p.email, name: who.name, token: who.token, step, dueMs: at });
    }
  }
  jobs.sort((a, b) => a.dueMs - b.dueMs);

  // One-off broadcasts to the whole active list. They go after the sequence emails (which have a short
  // window), only in daytime WAT, start on their date, and keep catching up for a week if the daily cap
  // holds some back. Anyone who has bought the bundle is left out, and nobody gets the same one twice.
  const watHour = new Date(nowMs + WAT_OFFSET_MIN * MIN).getUTCHours();
  const bundleBuyers = new Set(purchases.filter((p) => p.product === "bundle").map((p) => p.email));
  const extra = [];
  for (const b of broadcasts) {
    const start = watMidnightMs(b.date) + cfg.sendHourWat * HOUR;
    if (nowMs < start || nowMs >= start + 7 * DAY) continue;
    if (watHour < cfg.sendHourWat || watHour >= 21) continue;
    for (const c of audience) {
      if (!wanted(c.email) || bundleBuyers.has(c.email)) continue;
      if (!retryable(c.email, b.id)) continue;
      extra.push({ email: c.email, name: c.name, token: c.token, step: b, dueMs: start });
    }
  }
  return jobs.concat(extra);
}

function unsubscribeUrl(cfg, token) {
  return `${cfg.appUrl}/api/public/live/stop-emails?token=${encodeURIComponent(token)}`;
}

async function loadLeads() {
  const { rows } = await pool.query(
    `SELECT lower(c.email) AS email, c.name, c.unsubscribe_token AS token,
            to_char(min(r.event_date), 'YYYY-MM-DD') AS anchor
       FROM (SELECT email, event_date, unsubscribed_at FROM live_registrations
             UNION ALL
             SELECT email, event_date, unsubscribed_at FROM live_registrations_archive) r
       JOIN contacts c ON lower(c.email) = lower(r.email)
      WHERE c.status = 'active'
      GROUP BY c.id, c.email, c.name, c.unsubscribe_token
     HAVING bool_and(r.unsubscribed_at IS NULL)`
  );
  return rows;
}

async function loadFree() {
  const { rows } = await pool.query(
    `SELECT lower(c.email) AS email, c.name, c.unsubscribe_token AS token,
            (extract(epoch from fb.signed_up_at) * 1000)::bigint AS "joinedMs", (fb.paid_at IS NOT NULL) AS paid
       FROM contacts c
       JOIN contact_segments cs ON cs.contact_id = c.id
       JOIN segments s ON s.id = cs.segment_id
       JOIN free_blueprint fb ON fb.email = lower(c.email)
      WHERE c.status = 'active' AND lower(s.name) = lower($1)`,
    [FREE_SEGMENT]
  );
  return rows.map((r) => ({ ...r, joinedMs: Number(r.joinedMs) }));
}

// Broadcasts go only to these lists (segments), by name. Override with SEQ_BROADCAST_SEGMENTS (comma
// separated names), or set it to * to send to every active contact.
const BROADCAST_SEGMENTS_DEFAULT = "Free Blueprint,Just me";

async function loadAudience() {
  const raw = (process.env.SEQ_BROADCAST_SEGMENTS || BROADCAST_SEGMENTS_DEFAULT).trim();
  if (raw === "*") {
    const { rows } = await pool.query(
      "SELECT lower(email) AS email, name, unsubscribe_token AS token FROM contacts WHERE status = 'active' ORDER BY id"
    );
    return rows;
  }
  const names = raw.split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (c.id) lower(c.email) AS email, c.name, c.unsubscribe_token AS token
       FROM contacts c
       JOIN contact_segments cs ON cs.contact_id = c.id
       JOIN segments s ON s.id = cs.segment_id
      WHERE c.status = 'active' AND lower(s.name) = ANY($1::text[])
      ORDER BY c.id`,
    [names]
  );
  return rows;
}

async function loadPurchases() {
  const { rows } = await pool.query("SELECT lower(email) AS email, product, (extract(epoch from purchased_at) * 1000)::bigint AS at FROM sequence_purchases");
  return rows.map((r) => ({ email: r.email, product: r.product, atMs: Number(r.at) }));
}

async function loadBuyers(emails) {
  if (!emails.length) return new Map();
  const { rows } = await pool.query(
    "SELECT lower(email) AS email, name, unsubscribe_token AS token FROM contacts WHERE status = 'active' AND lower(email) = ANY($1::text[])",
    [emails]
  );
  return new Map(rows.map((r) => [r.email, { name: r.name, token: r.token }]));
}

async function loadLogs() {
  const { rows } = await pool.query("SELECT id, email, step, status, attempts, updated_at, sent_at FROM sequence_log");
  return rows;
}

// How many emails have gone out today (WAT), live reminders included, because Resend's cap counts all of them.
async function sentToday(nowMs) {
  const since = new Date(watDayStartMs(nowMs));
  const a = await pool.query("SELECT count(*)::int AS n FROM sequence_log WHERE status = 'sent' AND sent_at >= $1", [since]);
  const b = await pool.query("SELECT count(*)::int AS n FROM live_reminder_log WHERE status = 'sent' AND sent_at >= $1", [since]);
  return a.rows[0].n + b.rows[0].n;
}

async function claim(job, existing) {
  if (!existing) {
    const { rows } = await pool.query(
      `INSERT INTO sequence_log (email, step, status, attempts) VALUES ($1, $2, 'pending', 1)
       ON CONFLICT (email, step) DO NOTHING RETURNING id`,
      [job.email, job.step.id]
    );
    return rows[0] ? rows[0].id : null;
  }
  const { rows } = await pool.query(
    `UPDATE sequence_log SET status = 'pending', attempts = attempts + 1, error = NULL, updated_at = now()
      WHERE id = $1 AND attempts = $2 RETURNING id`,
    [existing.id, existing.attempts]
  );
  return rows[0] ? rows[0].id : null;
}

async function finish(logId, result) {
  if (result.ok) {
    await pool.query(
      "UPDATE sequence_log SET status = 'sent', provider_message_id = $2, error = NULL, sent_at = now(), updated_at = now() WHERE id = $1",
      [logId, result.id || null]
    );
  } else {
    await pool.query(
      "UPDATE sequence_log SET status = 'failed', error = $2, updated_at = now() WHERE id = $1",
      [logId, String(result.error || "unknown error").slice(0, 300)]
    );
  }
}

const { downloadUrl } = require("./download");

function sendStep(cfg, step, who, token, opts = {}) {
  const url = unsubscribeUrl(cfg, token);
  const { subject, html, text } = render(step, { name: who }, url, { ...opts, blueprintUrl: downloadUrl(cfg, opts.to) });
  return sendEmail({
    to: opts.to,
    subject, html, text,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    fromEmail: process.env.FROM_EMAIL,
    fromName: cfg.fromName,
    replyTo: cfg.replyTo || undefined,
  });
}

let running = false;

// One pass: work out what is due, send it (within the daily cap), record it.
async function runSequence({ dryRun = false, now = Date.now() } = {}) {
  const cfg = sequenceConfig();
  if (!cfg.enabled && !dryRun) return { ok: true, enabled: false, note: "SEQ_ENABLED is not true, so nothing is sent." };
  if (running) return { ok: true, enabled: cfg.enabled, skipped: "a run is already in progress" };
  running = true;
  try {
    if (!configStatus().configured) return { ok: false, enabled: cfg.enabled, error: "Email is not configured." };
    if (!cfg.appUrl) return { ok: false, enabled: cfg.enabled, error: "APP_URL is not set, so unsubscribe links can't be built." };

    const [leads, purchases, logs, audience, free] = await Promise.all([loadLeads(), loadPurchases(), loadLogs(), loadAudience(), loadFree()]);
    const buyers = await loadBuyers([...new Set(purchases.map((p) => p.email))]);
    const logByKey = new Map(logs.map((l) => [`${l.email}|${l.step}`, l]));

    const due = plan(now, { leads, purchases, buyers, logs, audience, free }, cfg);
    const used = await sentToday(now);
    const room = Math.max(0, cfg.dailyCap - used);
    const jobs = due.slice(0, Math.min(room, cfg.maxPerRun));

    const summary = {
      ok: true, enabled: cfg.enabled, dryRun, due: due.length, sent: 0, failed: 0, skipped: 0, errors: [],
      dailyCap: cfg.dailyCap, sentToday: used, heldByCap: Math.max(0, due.length - jobs.length),
    };
    if (summary.heldByCap > 0) summary.warning = `Daily cap reached (${used} of ${cfg.dailyCap} sent today): ${summary.heldByCap} email(s) wait for the next run.`;
    if (dryRun) return { ...summary, would_send: jobs.map((j) => `${j.step.id} -> ${mask(j.email)}`) };

    for (const job of jobs) {
      const existing = logByKey.get(`${job.email}|${job.step.id}`);
      const logId = await claim(job, existing);
      if (!logId) { summary.skipped++; continue; }
      let result;
      try { result = await sendStep(cfg, job.step, job.name, job.token, { to: job.email }); }
      catch (err) { result = { ok: false, error: (err && err.message) || String(err) }; }
      await finish(logId, result);
      if (result.ok) summary.sent++;
      else {
        summary.failed++;
        if (summary.errors.length < 10) summary.errors.push(`${job.step.id} -> ${mask(job.email)}: ${maskIn(result.error)}`);
      }
      await sleep(SEND_GAP_MS);
    }
    if (summary.sent || summary.failed) console.log(`[sequence] run: sent ${summary.sent}, failed ${summary.failed}, held by cap ${summary.heldByCap}`);
    return summary;
  } finally {
    running = false;
  }
}

// Sends the Blueprint delivery email (F0) once the lunch payment is verified. The person asked for it, so it does not
// wait for SEQ_ENABLED or the daily cap. sequence_log makes sure it goes out only once.
async function deliverFree(email) {
  const cfg = sequenceConfig();
  try {
    if (!configStatus().configured || !cfg.appUrl) return;
    if (cfg.onlyEmail && email !== cfg.onlyEmail) return;
    if (!cfg.blueprintUrl) { console.error("[free] BLUEPRINT_DOWNLOAD_URL is not set: cannot deliver the Blueprint."); return; }
    const paid = (await pool.query("SELECT 1 FROM free_blueprint WHERE email = $1 AND paid_at IS NOT NULL", [email])).rows[0];
    if (!paid) return;                                            // the Blueprint is only for people who bought lunch
    const step = loadSteps().find((s) => s.id === "F0");
    const who = (await loadBuyers([email])).get(email);          // active contacts only
    if (!who) return;
    const existing = (await pool.query("SELECT id, status, attempts FROM sequence_log WHERE email = $1 AND step = 'F0'", [email])).rows[0];
    if (existing && (existing.status !== "failed" || existing.attempts >= MAX_ATTEMPTS)) return;
    const logId = await claim({ email, step }, existing);
    if (!logId) return;
    let result;
    try { result = await sendStep(cfg, step, who.name, who.token, { to: email }); }
    catch (err) { result = { ok: false, error: (err && err.message) || String(err) }; }
    await finish(logId, result);
  } catch (err) {
    console.error("[free] delivery failed:", maskIn(err.message));
  }
}

// Sends one email to the test address so each can be checked on a phone before the sequence goes live.
// Only ever sends to SEQ_TEST_EMAIL, so this endpoint cannot be used to mail anyone else.
async function sendTest(stepId, name) {
  const cfg = sequenceConfig();
  if (!cfg.testEmail) return { ok: false, error: "SEQ_TEST_EMAIL is not set." };
  const all = loadSteps().concat(loadBroadcasts());
  const step = all.find((s) => s.id.toLowerCase() === String(stepId || "").toLowerCase());
  if (!step) return { ok: false, error: "Unknown step. Use one of: " + all.map((s) => s.id).join(", ") };
  if (!configStatus().configured) return { ok: false, error: "Email is not configured." };
  if (!cfg.appUrl) return { ok: false, error: "APP_URL is not set." };
  const result = await sendStep(cfg, step, name || "there", "preview-link-not-real-" + crypto.randomBytes(4).toString("hex"), { to: cfg.testEmail, subjectPrefix: "[TEST] " });
  return result.ok ? { ok: true, sent: step.id, to: mask(cfg.testEmail) } : { ok: false, error: maskIn(result.error) };
}

async function sequenceStatus(now = Date.now()) {
  const cfg = sequenceConfig();
  const steps = loadSteps();
  const byStep = {};
  for (const r of (await pool.query("SELECT step, status, count(*)::int AS n FROM sequence_log GROUP BY 1, 2")).rows) (byStep[r.step] ||= {})[r.status] = r.n;
  const buyers = {};
  for (const r of (await pool.query("SELECT product, count(*)::int AS n FROM sequence_purchases GROUP BY 1")).rows) buyers[r.product] = r.n;
  const leads = (await loadLeads()).length;
  const failures = (await pool.query("SELECT email, step, attempts, error FROM sequence_log WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 20")).rows
    .map((f) => ({ ...f, email: mask(f.email), error: f.error ? maskIn(f.error) : f.error, gave_up: f.attempts >= MAX_ATTEMPTS }));
  const warnings = [];
  if (!cfg.replyTo) warnings.push("SEQ_REPLY_TO is not set: replies to these emails go to the sending address. Set it to an inbox you read.");
  if (!cfg.paystackSecret) warnings.push("PAYSTACK_SECRET_KEY is not set: purchases are not recorded automatically, so buyers keep getting sales emails until you record them by hand.");
  if (cfg.onlyEmail) warnings.push("SEQ_ONLY_EMAIL is set: only that one address is receiving the sequence (rehearsal mode).");
  return {
    ok: true,
    enabled: cfg.enabled, emails: steps.length, leadsInSequence: leads, buyers,
    sentToday: await sentToday(now), dailyCap: cfg.dailyCap,
    replyToSet: !!cfg.replyTo, paystackWebhookConfigured: !!cfg.paystackSecret, rehearsalMode: !!cfg.onlyEmail, testEmailSet: !!cfg.testEmail,
    byStep, failures, warnings,
  };
}

module.exports = { plan, deliverFree, runSequence, sendTest, sequenceStatus, watMidnightMs, watDayStartMs };
