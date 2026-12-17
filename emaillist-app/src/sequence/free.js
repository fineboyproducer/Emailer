"use strict";

const crypto = require("crypto");
const { pool, withTransaction } = require("../db");

const FREE_SEGMENT = "Free Blueprint";

// Adds a free Blueprint sign-up to the contact list (never changing an existing contact's status), files them in
// the "Free Blueprint" segment and records them in free_blueprint, unpaid. Safe to call twice: a second sign-up
// never resets the date or an earlier payment.
async function registerFree(clean, opts = {}) {
  const free = !opts.requiresLunch;
  return withTransaction(async (client) => {
    await client.query(
      "INSERT INTO contacts (name, email, unsubscribe_token) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [clean.firstName, clean.email, crypto.randomBytes(24).toString("hex")]
    );
    const contact = (await client.query("SELECT id FROM contacts WHERE lower(email) = lower($1)", [clean.email])).rows[0];
    await client.query(
      "INSERT INTO segments (name, description) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [FREE_SEGMENT, "People who signed up for the free 100K Streams Blueprint (added automatically)."]
    );
    const segment = (await client.query("SELECT id FROM segments WHERE lower(name) = lower($1)", [FREE_SEGMENT])).rows[0];
    await client.query(
      "INSERT INTO contact_segments (contact_id, segment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [contact.id, segment.id]
    );
    // Free mode: the sign-up itself unlocks the Blueprint (also for someone who signed up earlier and never paid lunch).
    await client.query(
      free
        ? "INSERT INTO free_blueprint (email, name, paid_at, paid_source) VALUES (lower($1), $2, now(), 'free') ON CONFLICT (email) DO UPDATE SET paid_at = COALESCE(free_blueprint.paid_at, now()), paid_source = COALESCE(free_blueprint.paid_source, 'free')"
        : "INSERT INTO free_blueprint (email, name) VALUES (lower($1), $2) ON CONFLICT (email) DO NOTHING",
      [clean.email, clean.firstName]
    );
  });
}

// Asks Paystack directly whether this payment reference is a successful lunch payment. Nothing the browser says is trusted.
async function verifyLunchReference(reference, cfg) {
  let res;
  try {
    res = await fetch(`${cfg.paystackApiBase}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${cfg.paystackSecret}` },
      signal: AbortSignal.timeout(10000),
    });
  } catch { return { ok: false, status: 502, error: "Could not reach Paystack. Try again in a minute." }; }
  if (!res.ok) return { ok: false, status: 402, error: "We could not find that payment." };
  const body = await res.json().catch(() => ({}));
  const d = (body && body.data) || {};
  if (!body.status || d.status !== "success") return { ok: false, status: 402, error: "That payment has not gone through." };
  if (String(d.currency || "").toUpperCase() !== "NGN" || !cfg.lunchAmounts.includes(Number(d.amount))) {
    return { ok: false, status: 402, error: "That payment is not a lunch payment." };
  }
  return { ok: true, amountKobo: Number(d.amount) };
}

// Marks a sign-up as paid. 'paid' = newly unlocked, 'already' = nothing to do (or no such sign-up), 'reference-used' = that
// payment already unlocked someone else.
async function markPaid({ email, reference, amountKobo, source }) {
  try {
    const { rows } = await pool.query(
      "UPDATE free_blueprint SET paid_at = now(), reference = $2, lunch_kobo = $3, paid_source = $4 WHERE email = lower($1) AND paid_at IS NULL RETURNING email",
      [email, reference || null, amountKobo || null, source]
    );
    return rows.length ? "paid" : "already";
  } catch (err) {
    if (err && err.code === "23505") return "reference-used";
    throw err;
  }
}

async function freeStatus(email) {
  return (await pool.query("SELECT paid_at FROM free_blueprint WHERE email = lower($1)", [email])).rows[0] || null;
}

// A Paystack charge.success for one of the lunch amounts: unlocks the Blueprint for the person who paid, when they
// paid with the email they signed up with. (Someone who paid with a different email is covered by the claim step.)
async function handleLunchPayment(d, cfg) {
  if (String(d.currency || "").toUpperCase() !== "NGN" || !cfg.lunchAmounts.includes(Number(d.amount))) return null;
  const email = String((d.customer && d.customer.email) || "").trim().toLowerCase();
  if (!email) return { ignored: "lunch payment without an email" };
  const state = await markPaid({ email, reference: d.reference ? String(d.reference).slice(0, 100) : null, amountKobo: Number(d.amount), source: "webhook" });
  return state === "paid" ? { lunch_paid: email } : { ignored: "lunch payment: nothing to unlock for this email" };
}

module.exports = { registerFree, verifyLunchReference, markPaid, freeStatus, handleLunchPayment, FREE_SEGMENT };
