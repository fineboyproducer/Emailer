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

// The file is kept in memory after the first fetch, so a click starts the download at once instead of waiting on Google.
let cache = null;   // { src, buf, type, at }
const TTL = 6 * 60 * 60 * 1000;
let loading = null;

async function loadFile(cfg) {
  const src = sourceUrl(cfg.blueprintUrl);
  if (cache && cache.src === src && Date.now() - cache.at < TTL) return cache;
  if (loading && loading.src === src) return loading.p;
  const p = (async () => {
    const r = await fetch(src, { redirect: "follow" });
    const type = String(r.headers.get("content-type") || "");
    if (!r.ok || /text\/html/i.test(type)) throw new Error(`source returned ${r.status} ${type}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 50 * 1024 * 1024) throw new Error("source file size is not usable");
    cache = { src, buf, type: type || "application/pdf", at: Date.now() };
    return cache;
  })();
  loading = { src, p };
  try { return await p; } finally { loading = null; }
}

module.exports = { sign, validToken, downloadUrl, sourceUrl, loadFile };
