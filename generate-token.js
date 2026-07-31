const { google } = require("googleapis");
require("dotenv").config();
const { getOAuthClientConfig } = require("./services/googleAuthConfig");

const { clientId, clientSecret, redirectUri } = getOAuthClientConfig();

const oauth2Client = new google.auth.OAuth2(
  clientId,
  clientSecret,
  redirectUri
);

const SCOPES = ["https://www.googleapis.com/auth/drive"];

async function generateAuthUrl() {
  const { default: open } = await import("open");

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
  });

  console.log("Authorize this app:");
  console.log(authUrl);

  await open(authUrl);
}

generateAuthUrl();
