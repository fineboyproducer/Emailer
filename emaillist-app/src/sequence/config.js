"use strict";

function num(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// "blueprint:35000,bundle:27750,bundle+pack:52750,agi:99700" (naira) -> { blueprint: 3500000, ... } (kobo)
function parseAmounts(raw) {
  const out = {};
  for (const part of String(raw || "blueprint:35000,bundle:27750,bundle+pack:52750,agi:99700").split(",")) {
    const [product, naira] = part.split(":").map((s) => s.trim());
    const n = Number(naira);
    // "bundle+pack" is the bundle bought together with the Afrobeat pack (a second price for the same product).
    if (["blueprint", "bundle", "bundle+pack", "agi"].includes(product) && Number.isFinite(n) && n > 0) out[product] = Math.round(n * 100);
  }
  return out;
}

// Read fresh on every call so an env change on the host takes effect after a restart.
function sequenceConfig(env = process.env) {
  return {
    enabled: ["1", "true", "yes"].includes(String(env.SEQ_ENABLED || "").toLowerCase()),
    sendHourWat: num(env.SEQ_SEND_HOUR_WAT, 8),         // lead emails go out from 8:00 AM WAT on their day
    leadLateHours: num(env.SEQ_LATE_HOURS, 30),         // how long after its time a lead email may still go out
    buyerLateHours: num(env.SEQ_BUYER_LATE_HOURS, 48),
    dailyCap: num(env.SEQ_DAILY_CAP, 80),               // total emails per WAT day, counting live reminders too
    maxPerRun: num(env.SEQ_MAX_PER_RUN, 40),
    onlyEmail: String(env.SEQ_ONLY_EMAIL || "").trim().toLowerCase(),   // rehearsal: send to this one address only
    testEmail: String(env.SEQ_TEST_EMAIL || "").trim().toLowerCase(),   // the only address /sequence/test may send to
    replyTo: String(env.SEQ_REPLY_TO || "").trim(),
    paystackSecret: String(env.PAYSTACK_SECRET_KEY || "").trim(),
    amounts: parseAmounts(env.SEQ_PRODUCT_AMOUNTS),
    // The three "buy me lunch" plates, in naira -> kobo. A payment of exactly one of these unlocks the free Blueprint.
    lunchAmounts: String(env.SEQ_LUNCH_AMOUNTS || "2800,6900,13900").split(",").map((s) => Math.round(Number(s.trim()) * 100)).filter((n) => Number.isFinite(n) && n > 0),
    // Where the Blueprint is downloaded from. Kept here (not in the public code) so it only ever goes out in the delivery email.
    // false (default): the Blueprint is free, sent at sign-up. true: it is only sent after a verified lunch payment.
    freeRequiresLunch: ["1", "true", "yes"].includes(String(env.FREE_REQUIRES_LUNCH || "").toLowerCase()),
    blueprintUrl: String(env.BLUEPRINT_DOWNLOAD_URL || "").trim(),
    paystackApiBase: String(env.PAYSTACK_API_BASE || "https://api.paystack.co").replace(/\/$/, ""),
    fromName: env.LIVE_FROM_NAME || env.FROM_NAME || "",
    appUrl: (env.APP_URL || "").replace(/\/$/, ""),
  };
}

module.exports = { sequenceConfig, parseAmounts };
