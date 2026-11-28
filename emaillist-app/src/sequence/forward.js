// Passes a verified Paystack webhook on to a second system (the website's verified-payments recorder).
// Paystack lets you set only ONE live webhook address, so this app stays the address Paystack calls and
// hands an identical copy (same raw body, same signature header) to PAYSTACK_FORWARD_URL.
// It is strictly best-effort: it never waits, never throws and never changes what we answer Paystack.
// Off unless PAYSTACK_FORWARD_URL is set.
function forwardPaystack(rawBody, signature, url, fetchImpl) {
  const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!url || !f || !signature) return null;
  try {
    const p = f(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-paystack-signature": signature },
      body: rawBody,
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
    });
    return Promise.resolve(p)
      .then((r) => { if (!r.ok) console.warn(`[paystack] forward answered ${r.status}`); return r.status; })
      .catch((err) => { console.warn("[paystack] forward failed:", err && err.message); return null; });
  } catch (err) {
    console.warn("[paystack] forward failed:", err && err.message);
    return null;
  }
}
module.exports = { forwardPaystack };
