const test = require("node:test");
const assert = require("node:assert/strict");

const {
  AparecidaHttpClient,
  AparecidaSessionService,
  AparecidaSignatureService
} = require("../dist/index.js");

class SessionStub extends AparecidaSessionService {
  async getToken() {
    return "public-token";
  }
}

test("AparecidaHttpClient composes expected default headers", () => {
  process.env.APARECIDA_SIGNATURE_ENABLED = "false";
  const client = new AparecidaHttpClient(new SessionStub(), new AparecidaSignatureService());
  const headers = client.buildHeadersForTest("public-token", "POST");

  assert.equal(headers["x-client-id"], "sig-frontend");
  assert.equal(headers["x-id"], "sig");
  assert.equal(headers["x-modulo"], "24");
  assert.equal(headers["x-origin"], "https://sigp.aparecida.go.gov.br");
  assert.equal(headers["x-auth-token"], "public-token");
  assert.equal(headers.method, "POST");
  assert.ok(headers["x-timestamp"]);
  assert.equal(headers["x-request-signature"], undefined);
});
