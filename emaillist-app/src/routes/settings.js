const express = require("express");
const rateLimit = require("express-rate-limit");
const { requireLogin } = require("../middleware/auth");
const { configStatus, testConnection } = require("../emailProvider");
const { pool } = require("../db");
const { cleanMeetUrl, upcomingLives } = require("../live/meetlinks");

const router = express.Router();

const testLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: { error: "Too many connection tests. Wait a few minutes and try again." },
});

// GET /api/settings/resend-status - non-secret snapshot for the diagnostic panel
router.get("/resend-status", requireLogin, (req, res) => {
  res.json(configStatus());
});

// POST /api/settings/resend-test - actually calls Resend to confirm the key works
router.post("/resend-test", requireLogin, testLimiter, async (req, res) => {
  const result = await testConnection();
  if (!result.ok) {
    return res.status(502).json({ error: result.error, code: result.code });
  }
  res.json({ ok: true });
});

// GET /api/settings/db-status - confirms the app can actually reach Supabase
router.get("/db-status", requireLogin, async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, configured: !!(process.env.SUPABASE_DB_URL || process.env.DATABASE_URL) });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// GET /api/settings/live-meet - the next live Fridays and the Meet link set for each (links stay private to logged-in users)
router.get("/live-meet", requireLogin, async (req, res) => {
  try {
    const lives = upcomingLives();
    const { rows } = await pool.query(
      "SELECT to_char(event_date, 'YYYY-MM-DD') AS d, url FROM live_meet_links WHERE event_date = ANY($1::date[])",
      [lives.map((l) => l.date)]
    );
    const byDate = new Map(rows.map((r) => [r.d, r.url]));
    res.json({ lives: lives.map((l) => ({ ...l, url: byDate.get(l.date) || "" })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/settings/live-meet { date, url } - add or replace the Meet link for one of those Fridays
router.post("/live-meet", requireLogin, async (req, res) => {
  try {
    const date = String((req.body && req.body.date) || "");
    if (!upcomingLives().some((l) => l.date === date)) return res.status(400).json({ error: "Pick one of the upcoming live dates." });
    const url = cleanMeetUrl(req.body && req.body.url);
    if (!url) return res.status(400).json({ error: "That doesn't look like a Google Meet link. It should look like https://meet.google.com/abc-defg-hij" });
    await pool.query(
      "INSERT INTO live_meet_links (event_date, url) VALUES ($1, $2) ON CONFLICT (event_date) DO UPDATE SET url = EXCLUDED.url",
      [date, url]
    );
    res.json({ ok: true, date, url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
