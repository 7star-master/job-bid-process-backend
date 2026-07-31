const fs = require("fs");
const path = require("path");

function parseJsonEnv(envName) {
  const value = process.env[envName];
  if (!value) return null;

  try {
    return JSON.parse(value);
  } catch (err) {
    throw new Error(`Invalid JSON in ${envName}: ${err.message}`);
  }
}

function loadJsonFromEnvOrFile(envName, filePath) {
  const envValue = parseJsonEnv(envName);
  if (envValue) return envValue;

  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
    }
  }

  return null;
}

function getServiceAccountKeyPath() {
  return process.env.GOOGLE_DRIVE_KEY_FILE
    ? path.resolve(process.cwd(), process.env.GOOGLE_DRIVE_KEY_FILE)
    : path.join(process.cwd(), "key/google-drive.json");
}

function getOAuthPaths() {
  return {
    credentialsPath: path.join(process.cwd(), "key/credentials.json"),
    tokenPath: path.join(process.cwd(), "key/token.json"),
  };
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return value;
}

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is missing or empty.`);
  }
  if (value !== value.trim()) {
    throw new Error(`${label} must not contain surrounding whitespace.`);
  }
  return value;
}

function rejectPlaceholder(value, label) {
  if (/^(?:your[_-]|replace|changeme|example|placeholder)/i.test(value)) {
    throw new Error(`${label} still contains a placeholder value.`);
  }
}

function getServiceAccountCredentials() {
  const keyPath = getServiceAccountKeyPath();
  const credentials = loadJsonFromEnvOrFile(
    "GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON",
    keyPath
  );

  if (!credentials) {
    throw new Error(
      `Service account credentials missing. Provide GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON or ${keyPath}.`
    );
  }

  requireObject(credentials, "Google Drive service account credentials");
  if (credentials.type !== "service_account") {
    throw new Error(
      "Google Drive service account credentials must have type=service_account."
    );
  }
  requireNonEmptyString(
    credentials.client_email,
    "Google Drive service account client_email"
  );
  if (
    typeof credentials.private_key !== "string" ||
    !credentials.private_key.trim()
  ) {
    throw new Error("Google Drive service account private_key is missing or empty.");
  }

  return credentials;
}

function getOAuthCredentials() {
  const { credentialsPath } = getOAuthPaths();
  const credentials = loadJsonFromEnvOrFile(
    "GOOGLE_DRIVE_CREDENTIALS_JSON",
    credentialsPath
  );

  if (!credentials) {
    throw new Error(
      "OAuth credentials missing. Provide GOOGLE_DRIVE_CREDENTIALS_JSON or key/credentials.json."
    );
  }

  return requireObject(credentials, "Google Drive OAuth credentials");
}

function getOAuthClientConfig() {
  const credentials = getOAuthCredentials();
  const oauthConfig = credentials.installed || credentials.web;

  if (!oauthConfig) {
    throw new Error(
      "Unsupported Google Drive OAuth credentials format. Expected an installed or web client config."
    );
  }

  requireObject(oauthConfig, "Google Drive OAuth client config");
  const clientId = requireNonEmptyString(
    oauthConfig.client_id,
    "Google Drive OAuth client_id"
  );
  const clientSecret = requireNonEmptyString(
    oauthConfig.client_secret,
    "Google Drive OAuth client_secret"
  );
  rejectPlaceholder(clientId, "Google Drive OAuth client_id");
  rejectPlaceholder(clientSecret, "Google Drive OAuth client_secret");

  if (!clientId.endsWith(".apps.googleusercontent.com")) {
    throw new Error(
      "Google Drive OAuth client_id is not a Google OAuth client ID."
    );
  }

  if (
    !Array.isArray(oauthConfig.redirect_uris) ||
    !oauthConfig.redirect_uris.length
  ) {
    throw new Error(
      "Google Drive OAuth redirect_uris must contain at least one URI."
    );
  }
  const redirectUri = requireNonEmptyString(
    oauthConfig.redirect_uris[0],
    "Google Drive OAuth redirect URI"
  );

  return { clientId, clientSecret, redirectUri };
}

function getOAuthToken() {
  const { tokenPath } = getOAuthPaths();
  const token = loadJsonFromEnvOrFile("GOOGLE_DRIVE_TOKEN_JSON", tokenPath);

  if (!token) {
    throw new Error(
      "OAuth token missing. Provide GOOGLE_DRIVE_TOKEN_JSON or key/token.json."
    );
  }

  requireObject(token, "Google Drive OAuth token");
  requireNonEmptyString(
    token.refresh_token,
    "Google Drive OAuth refresh_token"
  );

  return token;
}

module.exports = {
  getOAuthCredentials,
  getOAuthClientConfig,
  getOAuthPaths,
  getOAuthToken,
  getServiceAccountCredentials,
  getServiceAccountKeyPath,
  parseJsonEnv,
};
