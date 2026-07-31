const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createSafeGoogleDriveError,
  formatGoogleDriveError,
  redactSensitiveText,
} = require("../services/googleDriveErrors");

test("redacts OAuth tokens and client secrets from text", () => {
  const unsafe =
    "refresh_token=1//refreshSecret access_token=ya29.accessSecret " +
    "client_secret=plainClientSecret " +
    "refresh_token' => 'anotherRefreshSecret' " +
    "authorization: Bearer arbitraryBearerSecret";
  const safe = redactSensitiveText(unsafe);

  assert.doesNotMatch(
    safe,
    /refreshSecret|accessSecret|plainClientSecret|anotherRefreshSecret|arbitraryBearerSecret/
  );
  assert.match(safe, /REDACTED/);
});

test("turns invalid_client responses into actionable, secret-free errors", () => {
  const sourceError = new Error("request failed for 1//refreshSecret");
  sourceError.response = {
    status: 401,
    data: {
      error: "invalid_client",
      error_description: "The provided client secret is invalid.",
    },
  };

  const message = formatGoogleDriveError(sourceError);
  const wrapped = createSafeGoogleDriveError(sourceError, "Upload failed");

  assert.match(message, /invalid_client/);
  assert.match(message, /generate a new token/);
  assert.doesNotMatch(message, /refreshSecret/);
  assert.doesNotMatch(wrapped.message, /refreshSecret/);
  assert.equal(wrapped.code, "GOOGLE_DRIVE_INVALID_CLIENT");
  assert.equal(wrapped.retryable, false);
});
