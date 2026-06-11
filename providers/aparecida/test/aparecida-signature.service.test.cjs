const test = require("node:test");
const assert = require("node:assert/strict");

const { AparecidaSignatureService } = require("../dist/index.js");

test("AparecidaSignatureService omits signature when disabled", () => {
  process.env.APARECIDA_SIGNATURE_ENABLED = "false";
  process.env.APARECIDA_SIGNATURE_SECRET = "secret";
  const service = new AparecidaSignatureService();

  assert.deepEqual(service.buildHeaders(1717336800000), {
    timestamp: "1717336800000"
  });
});

test("AparecidaSignatureService generates deterministic HMAC when enabled", () => {
  process.env.APARECIDA_SIGNATURE_ENABLED = "true";
  process.env.APARECIDA_SIGNATURE_SECRET = "request-prodata-hash-code";
  const service = new AparecidaSignatureService();

  const headers = service.buildHeaders(1717336800000);

  assert.equal(headers.timestamp, "1717336800000");
  assert.equal(headers.signature, "Ok3gOElOPpLasMWKnB2WItiVk+/5Qy8f0wcYPVQ8T9U=");
});
