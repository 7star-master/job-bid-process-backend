const MAX_SAFE_ERROR_LENGTH = 1000;

function redactSensitiveText(value) {
  return String(value || "")
    .replace(
      /-----BEGIN(?: RSA)? PRIVATE KEY-----[\s\S]*?-----END(?: RSA)? PRIVATE KEY-----/gi,
      "[REDACTED_PRIVATE_KEY]"
    )
    .replace(/\b1\/\/[A-Za-z0-9._-]+\b/g, "[REDACTED_REFRESH_TOKEN]")
    .replace(/\bya29\.[A-Za-z0-9._-]+\b/g, "[REDACTED_ACCESS_TOKEN]")
    .replace(/\bGOCSPX-[A-Za-z0-9_-]+\b/g, "[REDACTED_CLIENT_SECRET]")
    .replace(/(authorization\s*:\s*Bearer\s+)[^\s,;}]+/gi, "$1[REDACTED]")
    .replace(
      /((?:refresh_token|access_token|client_secret|private_key|authorization)[\s'\"]*(?:=>|:|=)[\s'\"]*)[^'\"\s,;}]+/gi,
      "$1[REDACTED]"
    )
    .slice(0, MAX_SAFE_ERROR_LENGTH);
}

function getGoogleErrorDetails(error) {
  const responseData = error?.response?.data || error?.body;
  const code =
    (typeof responseData === "object" && responseData?.error) ||
    error?.code ||
    error?.status;
  const description =
    (typeof responseData === "object" && responseData?.error_description) ||
    error?.message ||
    "Unknown Google Drive error";

  return {
    code: redactSensitiveText(code),
    description: redactSensitiveText(description),
  };
}

function formatGoogleDriveError(error) {
  const { code, description } = getGoogleErrorDetails(error);
  const normalizedCode = code.toLowerCase();
  const normalizedDescription = description.toLowerCase();

  if (
    normalizedCode === "invalid_client" ||
    normalizedDescription.includes("invalid_client")
  ) {
    return (
      "Google Drive OAuth client credentials were rejected (invalid_client). " +
      "Replace the OAuth client ID/secret pair and generate a new token with that same client."
    );
  }

  if (
    normalizedCode === "invalid_grant" ||
    normalizedDescription.includes("invalid_grant")
  ) {
    return (
      "Google Drive OAuth token was rejected (invalid_grant). " +
      "Revoke the old token and authorize again with the configured OAuth client."
    );
  }

  const status = error?.response?.status || error?.status;
  const statusLabel = status ? ` (HTTP ${status})` : "";
  const codeLabel = code && String(code) !== String(status) ? ` [${code}]` : "";
  return `Google Drive request failed${statusLabel}${codeLabel}: ${description}`;
}

function createSafeGoogleDriveError(error, context = "Google Drive request failed") {
  const safeError = new Error(`${context}: ${formatGoogleDriveError(error)}`);
  const { code, description } = getGoogleErrorDetails(error);
  const classificationText = `${code} ${description}`.toLowerCase();

  safeError.name = "GoogleDriveError";
  safeError.code = "GOOGLE_DRIVE_ERROR";

  if (error?.retryable === false) {
    safeError.retryable = false;
    if (String(error.code || "").startsWith("GOOGLE_DRIVE_")) {
      safeError.code = error.code;
    }
  }

  if (classificationText.includes("invalid_client")) {
    safeError.code = "GOOGLE_DRIVE_INVALID_CLIENT";
    safeError.retryable = false;
  } else if (classificationText.includes("invalid_grant")) {
    safeError.code = "GOOGLE_DRIVE_INVALID_GRANT";
    safeError.retryable = false;
  } else if (
    /credentials? (?:missing|must|is not)|client_(?:id|secret)|private_key|refresh_token/.test(
      classificationText
    )
  ) {
    safeError.code = "GOOGLE_DRIVE_CONFIG_ERROR";
    safeError.retryable = false;
  }

  return safeError;
}

module.exports = {
  createSafeGoogleDriveError,
  formatGoogleDriveError,
  redactSensitiveText,
};
