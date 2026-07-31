const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getOAuthClientConfig,
  getOAuthToken,
} = require("../services/googleAuthConfig");

function withEnv(name, value, callback) {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return callback();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

test("validates the OAuth client shape without exposing values", () => {
  const credentials = JSON.stringify({
    installed: {
      client_id: "123.apps.googleusercontent.com",
      client_secret: "GOCSPX-test-secret",
      redirect_uris: ["http://localhost"],
    },
  });

  withEnv("GOOGLE_DRIVE_CREDENTIALS_JSON", credentials, () => {
    assert.deepEqual(getOAuthClientConfig(), {
      clientId: "123.apps.googleusercontent.com",
      clientSecret: "GOCSPX-test-secret",
      redirectUri: "http://localhost",
    });
  });
});

test("rejects placeholder OAuth credentials", () => {
  const credentials = JSON.stringify({
    installed: {
      client_id: "your_client_id",
      client_secret: "your_client_secret",
      redirect_uris: ["http://localhost"],
    },
  });

  withEnv("GOOGLE_DRIVE_CREDENTIALS_JSON", credentials, () => {
    assert.throws(() => getOAuthClientConfig(), /placeholder/);
  });
});

test("requires a refresh token for long-running uploads", () => {
  withEnv("GOOGLE_DRIVE_TOKEN_JSON", JSON.stringify({ access_token: "short-lived" }), () => {
    assert.throws(() => getOAuthToken(), /refresh_token/);
  });
});
