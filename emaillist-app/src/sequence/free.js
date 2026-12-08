"use strict";

const crypto = require("crypto");
const { withTransaction } = require("../db");

const FREE_SEGMENT = "Free Blueprint";

// Adds a free Blueprint sign-up to the contact list (never changing an existing contact's status)
// and files them in the "Free Blueprint" segment. Safe to call twice.
async function registerFree(clean) {
  return withTransaction(async (client) => {
    await client.query(
      "INSERT INTO contacts (name, email, unsubscribe_token) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [clean.firstName, clean.email, crypto.randomBytes(24).toString("hex")]
    );
    const contact = (await client.query("SELECT id FROM contacts WHERE lower(email) = lower($1)", [clean.email])).rows[0];
    await client.query(
      "INSERT INTO segments (name, description) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [FREE_SEGMENT, "People who got the free 100K Streams Blueprint (added automatically)."]
    );
    const segment = (await client.query("SELECT id FROM segments WHERE lower(name) = lower($1)", [FREE_SEGMENT])).rows[0];
    await client.query(
      "INSERT INTO contact_segments (contact_id, segment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [contact.id, segment.id]
    );
  });
}

module.exports = { registerFree, FREE_SEGMENT };
