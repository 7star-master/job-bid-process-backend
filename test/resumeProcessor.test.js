const test = require("node:test");
const assert = require("node:assert/strict");

const { __private } = require("../services/resumeProcessor");

test("worker retry backoff is exponential and capped", () => {
  assert.equal(__private.calculateRetryDelayMs(1, 60000, 900000), 60000);
  assert.equal(__private.calculateRetryDelayMs(2, 60000, 900000), 120000);
  assert.equal(__private.calculateRetryDelayMs(10, 60000, 900000), 900000);
});

test("worker config honors the Drive upload flag and validates booleans", () => {
  const config = __private.getWorkerConfig({ UPLOAD_RESUMES_TO_DRIVE: "true" });
  assert.equal(config.uploadToDrive, true);
  assert.throws(
    () => __private.getWorkerConfig({ UPLOAD_RESUMES_TO_DRIVE: "yes" }),
    /must be either true or false/
  );
});

test("claim filter accepts Pending and only stale or legacy Generating work", () => {
  const now = new Date("2026-07-31T20:00:00.000Z");
  const filter = __private.buildClaimFilter(now, 900000);
  const statusClauses = filter.$and[0].$or;

  assert.deepEqual(statusClauses[0], { status: "Pending" });
  assert.deepEqual(statusClauses[1], {
    status: "Generating",
    resumeGenerationStartedAt: {
      $lte: new Date("2026-07-31T19:45:00.000Z"),
    },
  });
  assert.deepEqual(statusClauses[2], {
    status: "Generating",
    resumeGenerationStartedAt: { $exists: false },
  });
});

test("permanent auth/config failures are not retried by the worker", () => {
  assert.equal(__private.isRetryableFailure({ retryable: false }), false);
  assert.equal(
    __private.isRetryableFailure({ response: { status: 401 } }),
    false
  );
  assert.equal(
    __private.isRetryableFailure(new Error("The provided client secret is invalid.")),
    false
  );
  assert.equal(__private.isRetryableFailure({ status: 429 }), true);
  assert.equal(__private.isRetryableFailure({ retryable: true }), true);
});
