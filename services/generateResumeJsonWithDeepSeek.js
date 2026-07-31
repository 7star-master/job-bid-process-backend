const OpenAI = require("openai");
const dotenv = require("dotenv");
const getPrompt = require("../utils/getPrompt");

dotenv.config({ quiet: true });

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const DEFAULT_MODEL = "deepseek-v4-flash";
const SUPPORTED_MODELS = new Set(["deepseek-v4-flash", "deepseek-v4-pro"]);
const LEGACY_MODEL_MAP = new Map([
  ["deepseek-chat", "deepseek-v4-flash"],
  ["deepseek-reasoner", "deepseek-v4-flash"],
]);
const warnedLegacyModels = new Set();

class DeepSeekResponseError extends Error {
  constructor(message, { retryable = false, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "DeepSeekResponseError";
    this.retryable = retryable;
  }
}

function readIntegerEnv(env, name, fallback, { min = 0, max = Infinity } = {}) {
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

function readNumberEnv(env, name, fallback, { min = -Infinity, max = Infinity } = {}) {
  const rawValue = env[name];
  if (rawValue === undefined || String(rawValue).trim() === "") {
    return fallback;
  }

  const value = Number(rawValue);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(
      `${name} must be a number between ${min} and ${max}; received ${JSON.stringify(
        rawValue
      )}.`
    );
  }

  return value;
}

function resolveDeepSeekModel(configuredModel) {
  const model = String(configuredModel || DEFAULT_MODEL).trim();
  const migratedModel = LEGACY_MODEL_MAP.get(model);

  if (migratedModel) {
    return { model: migratedModel, migratedFrom: model };
  }

  if (!SUPPORTED_MODELS.has(model)) {
    throw new Error(
      `Unsupported DEEPSEEK_MODEL ${JSON.stringify(
        model
      )}. Use deepseek-v4-flash or deepseek-v4-pro.`
    );
  }

  return { model, migratedFrom: null };
}

function normalizeBaseURL(rawBaseURL) {
  const value = String(rawBaseURL || DEFAULT_BASE_URL).trim();
  let parsed;

  try {
    parsed = new URL(value);
  } catch (_) {
    throw new Error(`DEEPSEEK_BASE_URL is not a valid URL: ${JSON.stringify(value)}.`);
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error("DEEPSEEK_BASE_URL must use http or https.");
  }

  return value.replace(/\/+$/, "");
}

function loadDeepSeekConfig(env = process.env) {
  const apiKey = String(env.DEEPSEEK_API_KEY || "").trim();
  if (!apiKey || apiKey === "YOUR_DEEPSEEK_API_KEY") {
    throw new Error("Missing DEEPSEEK_API_KEY in environment.");
  }

  const { model, migratedFrom } = resolveDeepSeekModel(env.DEEPSEEK_MODEL);
  const thinkingMode = String(env.DEEPSEEK_THINKING_MODE || "disabled")
    .trim()
    .toLowerCase();

  if (!['enabled', 'disabled'].includes(thinkingMode)) {
    throw new Error(
      "DEEPSEEK_THINKING_MODE must be either enabled or disabled."
    );
  }

  return {
    apiKey,
    baseURL: normalizeBaseURL(env.DEEPSEEK_BASE_URL),
    model,
    migratedFrom,
    thinkingMode,
    timeoutMs: readIntegerEnv(env, "DEEPSEEK_TIMEOUT_MS", 180000, {
      min: 1000,
      max: 900000,
    }),
    maxTokens: readIntegerEnv(env, "DEEPSEEK_MAX_TOKENS", 16384, {
      min: 1024,
      max: 384000,
    }),
    temperature: readNumberEnv(env, "DEEPSEEK_TEMPERATURE", 0.3, {
      min: 0,
      max: 2,
    }),
    responseRetries: readIntegerEnv(
      env,
      "DEEPSEEK_RESPONSE_RETRIES",
      2,
      { min: 0, max: 5 }
    ),
    retryBaseMs: readIntegerEnv(env, "DEEPSEEK_RETRY_BASE_MS", 1000, {
      min: 0,
      max: 60000,
    }),
    httpRetries: readIntegerEnv(env, "DEEPSEEK_HTTP_RETRIES", 2, {
      min: 0,
      max: 5,
    }),
  };
}

function parseJsonContent(content) {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("DeepSeek returned an empty response.");
  }

  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const trimmedPayload = (fenced ? fenced[1] : content).trim();

  try {
    return JSON.parse(trimmedPayload);
  } catch (error) {
    const firstBrace = trimmedPayload.indexOf("{");
    const lastBrace = trimmedPayload.lastIndexOf("}");

    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmedPayload.slice(firstBrace, lastBrace + 1));
      } catch (_) {
        // Preserve the first parse error because it best describes the raw response.
      }
    }

    throw new Error(`DeepSeek returned invalid JSON: ${error.message}`);
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateResumeJson(resumeJSON) {
  if (!isPlainObject(resumeJSON)) {
    throw new Error("DeepSeek resume response must be a JSON object.");
  }

  if (!isPlainObject(resumeJSON.contact)) {
    throw new Error("DeepSeek resume response is missing a contact object.");
  }

  if (typeof resumeJSON.summary !== "string" || !resumeJSON.summary.trim()) {
    throw new Error("DeepSeek resume response is missing a summary string.");
  }

  for (const field of [
    "skills",
    "experiences",
    "projects",
    "certificates",
    "educations",
  ]) {
    if (!Array.isArray(resumeJSON[field])) {
      throw new Error(`DeepSeek resume response is missing a ${field} array.`);
    }
  }

  if (resumeJSON.skills.length === 0) {
    throw new Error("DeepSeek resume response must include at least one skill category.");
  }

  const invalidSkill = resumeJSON.skills.some((entry) => {
    if (!isPlainObject(entry)) return true;
    const values = Object.values(entry);
    return values.length !== 1 || typeof values[0] !== "string" || !values[0].trim();
  });
  if (invalidSkill) {
    throw new Error(
      "DeepSeek resume skills must be single-key objects with comma-separated string values."
    );
  }

  const invalidExperience = resumeJSON.experiences.some(
    (entry) =>
      !isPlainObject(entry) ||
      !Array.isArray(entry.bullets) ||
      entry.bullets.some(
        (bullet) =>
          !isPlainObject(bullet) ||
          typeof bullet.content !== "string" ||
          !bullet.content.trim()
      )
  );
  if (invalidExperience) {
    throw new Error(
      "DeepSeek resume experiences must contain a bullets array of content strings."
    );
  }

  for (const field of ["projects", "certificates", "educations"]) {
    if (resumeJSON[field].some((entry) => !isPlainObject(entry))) {
      throw new Error(`DeepSeek resume ${field} entries must be JSON objects.`);
    }
  }

  return resumeJSON;
}

function completionDiagnostics(completion, requestedModel) {
  const choice = completion?.choices?.[0];
  const details = [
    `model=${completion?.model || requestedModel}`,
    `finish_reason=${choice?.finish_reason || "missing"}`,
  ];

  if (completion?.id) details.push(`completion_id=${completion.id}`);
  if (Number.isFinite(completion?.usage?.completion_tokens)) {
    details.push(`completion_tokens=${completion.usage.completion_tokens}`);
  }
  if (
    Number.isFinite(
      completion?.usage?.completion_tokens_details?.reasoning_tokens
    )
  ) {
    details.push(
      `reasoning_tokens=${completion.usage.completion_tokens_details.reasoning_tokens}`
    );
  }

  return details.join(", ");
}

function readResumeFromCompletion(completion, requestedModel) {
  const choice = completion?.choices?.[0];
  const finishReason = choice?.finish_reason;
  const diagnostics = completionDiagnostics(completion, requestedModel);

  if (!choice) {
    throw new DeepSeekResponseError(
      `DeepSeek returned no completion choices (${diagnostics}).`,
      { retryable: true }
    );
  }

  if (finishReason === "length") {
    throw new DeepSeekResponseError(
      `DeepSeek truncated the resume because the token limit was reached (${diagnostics}). Increase DEEPSEEK_MAX_TOKENS or shorten the source data.`
    );
  }

  if (finishReason === "content_filter") {
    throw new DeepSeekResponseError(
      `DeepSeek omitted the resume due to its content filter (${diagnostics}).`
    );
  }

  if (finishReason === "tool_calls") {
    throw new DeepSeekResponseError(
      `DeepSeek returned an unexpected tool call instead of resume JSON (${diagnostics}).`
    );
  }

  if (finishReason === "insufficient_system_resource") {
    throw new DeepSeekResponseError(
      `DeepSeek could not complete the resume due to insufficient system resources (${diagnostics}).`,
      { retryable: true }
    );
  }

  const content = choice.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new DeepSeekResponseError(
      `DeepSeek returned an empty response (${diagnostics}).`,
      { retryable: true }
    );
  }

  try {
    return validateResumeJson(parseJsonContent(content));
  } catch (error) {
    throw new DeepSeekResponseError(`${error.message} (${diagnostics}).`, {
      retryable: finishReason === "stop" || !finishReason,
      cause: error,
    });
  }
}

function buildMessages(prompt, attempt) {
  const retryInstruction =
    attempt > 1
      ? " A previous attempt returned empty or unusable content. Begin the response immediately with {, include every required field, and end it with }."
      : "";

  return [
    {
      role: "system",
      content:
        "You generate ATS-optimized resumes. Return exactly one valid JSON object with no markdown, explanations, or surrounding text." +
        retryInstruction,
    },
    { role: "user", content: prompt },
  ];
}

function retryDelayMs(attempt, baseMs) {
  return Math.min(baseMs * 2 ** Math.max(0, attempt - 1), 60000);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getDeepSeekResponse(prompt, options = {}) {
  const env = options.env || process.env;
  const logger = options.logger || console;
  const sleepFn = options.sleep || sleep;
  const config = loadDeepSeekConfig(env);

  if (
    config.migratedFrom &&
    !warnedLegacyModels.has(config.migratedFrom)
  ) {
    logger.warn(
      `${config.migratedFrom} was retired by DeepSeek on 2026-07-24; using ${config.model}. Update DEEPSEEK_MODEL.`
    );
    warnedLegacyModels.add(config.migratedFrom);
  }

  const client =
    options.client ||
    new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: config.timeoutMs,
      maxRetries: config.httpRetries,
    });

  const totalAttempts = config.responseRetries + 1;
  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    try {
      const request = {
        model: config.model,
        messages: buildMessages(prompt, attempt),
        response_format: { type: "json_object" },
        thinking: { type: config.thinkingMode },
        max_tokens: config.maxTokens,
      };

      if (config.thinkingMode === "disabled") {
        request.temperature = config.temperature;
      }

      const completion = await client.chat.completions.create(request);
      return readResumeFromCompletion(completion, config.model);
    } catch (error) {
      const canRetry =
        error instanceof DeepSeekResponseError &&
        error.retryable &&
        attempt < totalAttempts;

      if (!canRetry) {
        if (error instanceof DeepSeekResponseError && attempt > 1) {
          throw new DeepSeekResponseError(
            `${error.message} Failed after ${attempt} attempts.`,
            { retryable: error.retryable, cause: error }
          );
        }
        throw error;
      }

      const delayMs = retryDelayMs(attempt, config.retryBaseMs);
      logger.warn(
        `DeepSeek resume response was unusable (attempt ${attempt}/${totalAttempts}): ${error.message} Retrying in ${delayMs}ms.`
      );
      await sleepFn(delayMs);
    }
  }

  throw new Error("DeepSeek resume generation exhausted all attempts.");
}

const generateResumeJsonWithDeepSeek = async (inputProfile, jobDescription) => {
  const { prompt } = await getPrompt(inputProfile, jobDescription);
  return getDeepSeekResponse(prompt);
};

module.exports = generateResumeJsonWithDeepSeek;
module.exports.__private = {
  DeepSeekResponseError,
  buildMessages,
  completionDiagnostics,
  getDeepSeekResponse,
  loadDeepSeekConfig,
  parseJsonContent,
  readResumeFromCompletion,
  resolveDeepSeekModel,
  retryDelayMs,
  validateResumeJson,
};
