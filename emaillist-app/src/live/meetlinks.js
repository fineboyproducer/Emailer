"use strict";

const { liveConfig } = require("./config");
const { nextSession, sessionForDate, whenLabel, MIN } = require("./session");

const MEET_RE = /^https:\/\/meet\.google\.com\/[a-z0-9-]+(\?[^\s]*)?$/i; // same rule as the database check

function cleanMeetUrl(raw) {
  const u = String(raw || "").trim();
  return MEET_RE.test(u) && u.length <= 200 ? u : null;
}

// The next `count` live Fridays, starting with the one a visitor would register for now.
function upcomingLives(now = Date.now(), count = 4) {
  const cfg = liveConfig();
  const out = [];
  let s = nextSession(now, cfg);
  for (let i = 0; i < count; i++) {
    out.push({ date: s.dateKey, label: whenLabel(s) });
    const [y, m, d] = s.dateKey.split("-").map(Number);
    s = sessionForDate(new Date(Date.UTC(y, m - 1, d + 7)).toISOString().slice(0, 10), cfg);
  }
  return out;
}

module.exports = { cleanMeetUrl, upcomingLives, MIN };
