const Application = require("../models/Application");
const generateResumeJsonWithDeepSeek = require("./generateResumeJsonWithDeepSeek");
const generateResumeDoc = require("./generateResumeDoc");
const path = require("path");

const log = (...args) =>
  console.error(new Date().toISOString(), "[resumeWorker]", ...args);

function readIntegerSetting(
  env,
  name,
  fallback,
  { min = 0, max = Number.MAX_SAFE_INTEGER } = {}
) {
  const rawValue = env[name];
  if (rawValue === undefined || String(rawValue).trim() === "") {
    return fallback;
  }

  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${name} must be an integer between ${min} and ${max}; received ${JSON.stringify(
        rawValue
      )}.`
    );
  }
  return value;
}

function readBooleanSetting(env, name, fallback) {
  const rawValue = env[name];
  if (rawValue === undefined || String(rawValue).trim() === "") {
    return fallback;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`${name} must be either true or false.`);
}

function getWorkerConfig(env = process.env) {
  const retryBaseMs = readIntegerSetting(
    env,
    "RESUME_GENERATION_RETRY_BASE_MS",
    60000,
    { min: 1000, max: 3600000 }
  );
  const retryMaxMs = readIntegerSetting(
    env,
    "RESUME_GENERATION_RETRY_MAX_MS",
    900000,
    { min: retryBaseMs, max: 86400000 }
  );

  return {
    uploadToDrive: readBooleanSetting(
      env,
      "UPLOAD_RESUMES_TO_DRIVE",
      false
    ),
    maxAttempts: readIntegerSetting(
      env,
      "RESUME_GENERATION_MAX_ATTEMPTS",
      3,
      { min: 1, max: 20 }
    ),
    retryBaseMs,
    retryMaxMs,
    leaseMs: readIntegerSetting(
      env,
      "RESUME_GENERATION_LEASE_MS",
      900000,
      { min: 60000, max: 86400000 }
    ),
    idlePollMs: readIntegerSetting(env, "RESUME_WORKER_IDLE_POLL_MS", 3000, {
      min: 250,
      max: 3600000,
    }),
    betweenJobsMs: readIntegerSetting(
      env,
      "RESUME_WORKER_BETWEEN_JOBS_MS",
      1000,
      { min: 0, max: 3600000 }
    ),
    errorBackoffMs: readIntegerSetting(
      env,
      "RESUME_WORKER_ERROR_BACKOFF_MS",
      5000,
      { min: 250, max: 3600000 }
    ),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function calculateRetryDelayMs(attempt, retryBaseMs, retryMaxMs) {
  const exponent = Math.max(0, Number(attempt) - 1);
  return Math.min(retryBaseMs * 2 ** exponent, retryMaxMs);
}

function buildClaimFilter(now, leaseMs) {
  const staleBefore = new Date(now.getTime() - leaseMs);

  return {
    resumeWordPath: { $in: [null, ""] },
    resumePDFPath: { $in: [null, ""] },
    $and: [
      {
        $or: [
          { status: "Pending" },
          {
            status: "Generating",
            resumeGenerationStartedAt: { $lte: staleBefore },
          },
          {
            status: "Generating",
            resumeGenerationStartedAt: { $exists: false },
          },
        ],
      },
      {
        $or: [
          { resumeGenerationNextAttemptAt: { $exists: false } },
          { resumeGenerationNextAttemptAt: null },
          { resumeGenerationNextAttemptAt: { $lte: now } },
        ],
      },
    ],
  };
}

async function claimOneResume(config, now = new Date()) {
  return Application.findOneAndUpdate(
    buildClaimFilter(now, config.leaseMs),
    {
      $set: {
        status: "Generating",
        resumeGenerationStartedAt: now,
      },
      $inc: { resumeGenerationAttempts: 1 },
    },
    {
      sort: { resumeGenerationNextAttemptAt: 1, _id: 1 },
      new: true,
    }
  ).populate("profile");
}

function errorStatus(error) {
  const candidates = [
    error?.status,
    error?.statusCode,
    error?.response?.status,
    error?.response?.statusCode,
  ];
  return candidates.find((value) => Number.isInteger(Number(value)));
}

function isRetryableFailure(error) {
  if (error?.retryable === true) return true;
  if (error?.retryable === false) return false;

  const status = Number(errorStatus(error));
  if ([400, 401, 403, 404, 422].includes(status)) return false;
  if (status === 408 || status === 409 || status === 429 || status >= 500) {
    return true;
  }

  const message = String(error?.message || error || "");
  if (
    /Missing DEEPSEEK_API_KEY|Unsupported DEEPSEEK_MODEL|DEEPSEEK_.*must be|DEEPSEEK_BASE_URL|Template file not found|invalid_client|client secret is invalid/i.test(
      message
    )
  ) {
    return false;
  }

  return true;
}

function safeErrorMessage(error) {
  const message = String(error?.message || error || "Unknown resume generation error");
  return message.slice(0, 2000);
}

async function recordResumeFailure(app, error, config) {
  const attempt = Math.max(1, Number(app.resumeGenerationAttempts) || 1);
  const message = safeErrorMessage(error);
  const shouldRetry =
    isRetryableFailure(error) && attempt < config.maxAttempts;

  if (!shouldRetry) {
    await Application.findByIdAndUpdate(app._id, {
      $set: {
        status: "Failed",
        resumeGenerationLastError: message,
      },
      $unset: {
        resumeGenerationStartedAt: "",
        resumeGenerationNextAttemptAt: "",
      },
    });
    log(
      "Resume generation failed permanently for application",
      app._id?.toString(),
      `after ${attempt} attempt(s):`,
      message
    );
    return;
  }

  const delayMs = calculateRetryDelayMs(
    attempt,
    config.retryBaseMs,
    config.retryMaxMs
  );
  const nextAttemptAt = new Date(Date.now() + delayMs);
  await Application.findByIdAndUpdate(app._id, {
    $set: {
      status: "Pending",
      resumeGenerationLastError: message,
      resumeGenerationNextAttemptAt: nextAttemptAt,
    },
    $unset: { resumeGenerationStartedAt: "" },
  });
  log(
    "Resume generation failed for application",
    app._id?.toString(),
    `on attempt ${attempt}/${config.maxAttempts}; retry scheduled for ${nextAttemptAt.toISOString()}:`,
    message
  );
}

async function processOneResume(config = getWorkerConfig()) {
  const app = await claimOneResume(config);
  if (!app) return false;

  log(
    "Generating resume for application",
    app._id?.toString(),
    `(attempt ${app.resumeGenerationAttempts}/${config.maxAttempts})`
  );

  try {
    if (!app.profile) {
      const error = new Error("Application has no populated profile.");
      error.retryable = false;
      throw error;
    }

    const resumeJSON = await generateResumeJsonWithDeepSeek(
      app.profile,
      app.description
    );

    const filenameSafeCompany = (app.company || "Company").replace(
      /[^\w\-]+/g,
      "_"
    );
    const filenameSafeTitle = (app.job_title || "Job").replace(
      /[^\w\-]+/g,
      "_"
    );

    const resumePath = await generateResumeDoc(
      resumeJSON,
      filenameSafeCompany,
      `${app.profile.fullName || ""}`.trim(),
      filenameSafeTitle,
      app.profile.template,
      config.uploadToDrive
    );

    const updateData = {
      status: "Generated",
      resumePDFPath: resumePath.pdfURL,
      resumeWordPath: resumePath.docxURL,
    };

    if (resumePath.driveLinks?.docxLink) {
      updateData.driveDocxLink = resumePath.driveLinks.docxLink;
    }
    if (resumePath.driveLinks?.docxDownloadLink) {
      updateData.driveDocxDownloadLink = resumePath.driveLinks.docxDownloadLink;
    }

    await Application.findByIdAndUpdate(app._id, {
      $set: updateData,
      $unset: {
        resumeGenerationStartedAt: "",
        resumeGenerationNextAttemptAt: "",
        resumeGenerationLastError: "",
      },
    });

    log(
      "Resume generated",
      app._id?.toString(),
      path.basename(resumePath.docxURL || "resume.docx")
    );
    if (resumePath.driveLinks) {
      log("Google Drive links stored for application", app._id?.toString());
    }
    return true;
  } catch (error) {
    await recordResumeFailure(app, error, config);
    return true;
  }
}

async function startResumeWorker(config) {
  let workerConfig;
  try {
    workerConfig = config || getWorkerConfig();
  } catch (error) {
    log("Worker configuration error:", safeErrorMessage(error));
    return;
  }

  log("Worker started.");
  while (true) {
    try {
      const didWork = await processOneResume(workerConfig);
      await sleep(
        didWork ? workerConfig.betweenJobsMs : workerConfig.idlePollMs
      );
    } catch (error) {
      log("Worker loop error:", safeErrorMessage(error));
      await sleep(workerConfig.errorBackoffMs);
    }
  }
}

module.exports = { startResumeWorker };
module.exports.__private = {
  buildClaimFilter,
  calculateRetryDelayMs,
  getWorkerConfig,
  isRetryableFailure,
  processOneResume,
  readBooleanSetting,
  recordResumeFailure,
  safeErrorMessage,
};
