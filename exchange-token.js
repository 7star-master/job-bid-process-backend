const fs = require("fs");
const { google } = require("googleapis");
require("dotenv").config();
const {
  getOAuthClientConfig,
  getOAuthPaths,
} = require("./services/googleAuthConfig");
const { formatGoogleDriveError } = require("./services/googleDriveErrors");

const { clientId, clientSecret, redirectUri } = getOAuthClientConfig();

const oauth2Client = new google.auth.OAuth2(
  clientId,
  clientSecret,
  redirectUri
);

const code = process.argv[2];

if (!code) {
  console.error("Missing authorization code");
  process.exit(1);
}

async function exchangeToken() {
  const { tokens } = await oauth2Client.getToken(code);
  const { tokenPath } = getOAuthPaths();
  fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2));
  console.log("token.json generated successfully");
}

exchangeToken().catch((error) => {
  console.error(`Token exchange failed: ${formatGoogleDriveError(error)}`);
  process.exitCode = 1;
});
