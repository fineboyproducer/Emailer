const test = require("node:test");
const assert = require("node:assert");
const { forwardPaystack } = require("../src/sequence/forward");

test("does nothing when no forward URL is set", () => {
  let called = false;
  assert.strictEqual(forwardPaystack(Buffer.from("{}"), "sig", "", () => { called = true; }), null);
  assert.strictEqual(called, false);
});

test("sends the same raw body and signature to the forward URL", async () => {
  let seen;
  const body = Buffer.from('{"event":"charge.success"}');
  const status = await forwardPaystack(body, "abc123", "https://x.test/hook", async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200 }; });
  assert.strictEqual(status, 200);
  assert.strictEqual(seen.url, "https://x.test/hook");
  assert.strictEqual(seen.opts.headers["x-paystack-signature"], "abc123");
  assert.strictEqual(seen.opts.body, body);
});

test("never throws when the forward fails or times out", async () => {
  assert.strictEqual(await forwardPaystack(Buffer.from("{}"), "s", "https://x.test", async () => { throw new Error("down"); }), null);
  assert.strictEqual(forwardPaystack(Buffer.from("{}"), "s", "https://x.test", () => { throw new Error("sync boom"); }), null);
});

test("answers normally when the other system returns an error", async () => {
  assert.strictEqual(await forwardPaystack(Buffer.from("{}"), "s", "https://x.test", async () => ({ ok: false, status: 500 })), 500);
});
