"use strict";

const { pool } = require("../db");
const { WAT_OFFSET_MIN } = require("./config");

const HOUR = 3600 * 1000;

// Moves registrations for lives that are over into live_registrations_archive, together with their
// reminder history, so live_registrations only holds the upcoming live. A live counts as over from
// 06:00 WAT the morning after it (the live itself is at 8 PM WAT). Rows that still have a reminder
// waiting to go are left alone. Everything happens in one transaction: either a row is fully moved
// or it stays where it was.
async function archiveFinishedLives({ now = Date.now(), dryRun = false } = {}) {
  // The newest event_date that is safe to archive: its day, plus 30 hours, has passed.
  const cutoff = new Date(now + WAT_OFFSET_MIN * 60 * 1000 - 30 * HOUR).toISOString().slice(0, 10);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT r.id FROM live_registrations r
        WHERE r.event_date <= $1::date
          AND NOT EXISTS (SELECT 1 FROM live_reminder_log l WHERE l.registration_id = r.id AND l.status = 'pending')
        FOR UPDATE`,
      [cutoff]
    );
    const ids = rows.map((r) => r.id);
    if (!ids.length || dryRun) {
      await client.query("ROLLBACK");
      return { ok: true, dryRun, cutoff, [dryRun ? "wouldArchive" : "archived"]: ids.length };
    }
    await client.query(
      `INSERT INTO live_registrations_archive
         (id, contact_id, first_name, email, whatsapp, artist_name, event_name, event_date, registered_at, unsubscribed_at, source)
       SELECT id, contact_id, first_name, email, whatsapp, artist_name, event_name, event_date, registered_at, unsubscribed_at, source
         FROM live_registrations WHERE id = ANY($1::bigint[])
       ON CONFLICT DO NOTHING`,
      [ids]
    );
    await client.query(
      `INSERT INTO live_reminder_log_archive
         (id, registration_id, kind, status, attempts, provider_message_id, error, created_at, updated_at, sent_at)
       SELECT id, registration_id, kind, status, attempts, provider_message_id, error, created_at, updated_at, sent_at
         FROM live_reminder_log WHERE registration_id = ANY($1::bigint[])
       ON CONFLICT DO NOTHING`,
      [ids]
    );
    // Only delete what is verifiably in the archive.
    const del = await client.query(
      `DELETE FROM live_registrations r
        WHERE r.id = ANY($1::bigint[]) AND EXISTS (SELECT 1 FROM live_registrations_archive a WHERE a.id = r.id)
        RETURNING r.id`,
      [ids]
    );
    await client.query("COMMIT");
    return { ok: true, dryRun: false, cutoff, archived: del.rows.length };
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (e) { /* ignore */ }
    return { ok: false, error: err.message };
  } finally {
    client.release();
  }
}

module.exports = { archiveFinishedLives };
