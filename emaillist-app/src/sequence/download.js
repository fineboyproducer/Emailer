"use strict";

const crypto = require("crypto");

// The Blueprint is delivered as a direct download from our own server, so the person never lands on Google Drive.
// The private source (BLUEPRINT_DOWNLOAD_URL) is only fetched server-side and never leaves the server.

function key(cfg) {
  return String(process.env.DOWNLOAD_SECRET || "") || crypto.createHash("sha256").update("dl|" + cfg.blueprintUrl + "|" + (cfg.paystackSecret || "")).digest("hex");
}

function sign(cfg, email) {
  return crypto.createHmac("sha256", key(cfg)).update(String(email).toLowerCase()).digest("hex").slice(0, 32);
}

function validToken(cfg, email, token) {
  const a = Buffer.from(sign(cfg, email));
  const b = Buffer.from(String(token || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The link we give to a sign-up: on our server, signed for their email.
function downloadUrl(cfg, email) {
  if (!cfg.blueprintUrl) return "";
  if (!cfg.appUrl || !email) return cfg.blueprintUrl;                 // no server address known: fall back to the plain link
  return `${cfg.appUrl}/api/public/live/free/download?e=${encodeURIComponent(String(email).toLowerCase())}&t=${sign(cfg, email)}`;
}

// A Google Drive share link becomes the direct-download address of the file. Any other link is used as it is.
function sourceUrl(url) {
  const m = String(url).match(/drive\.google\.com\/file\/d\/([\w-]+)/) || String(url).match(/drive\.google\.com\/.*[?&]id=([\w-]+)/);
  return m ? `https://drive.usercontent.google.com/download?id=${m[1]}&export=download&confirm=t` : String(url);
}

module.exports = { sign, validToken, downloadUrl, sourceUrl };
