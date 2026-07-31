const fs = require('fs');
const { google } = require('googleapis');
const readline = require('readline');
require('dotenv').config();
const {
    getOAuthClientConfig,
    getOAuthPaths,
} = require('./googleAuthConfig');
const { formatGoogleDriveError } = require('./googleDriveErrors');

const SCOPES = ['https://www.googleapis.com/auth/drive'];

/**
 * Generate OAuth2 token for the first time
 * Run this once to authenticate with Google
 */
async function authenticateGoogle() {
    try {
        const { tokenPath } = getOAuthPaths();

        // Load credentials
        const { clientId, clientSecret, redirectUri } = getOAuthClientConfig();

        // Create OAuth2 client
        const oauth2Client = new google.auth.OAuth2(
            clientId,
            clientSecret,
            redirectUri
        );

        // Generate auth URL
        const authUrl = oauth2Client.generateAuthUrl({
            access_type: 'offline',
            scope: SCOPES,
        });

        console.log('Authorize this app by visiting this url:', authUrl);

        // Get the authorization code from user
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
        });

        rl.question('Enter the code from that page here: ', async (code) => {
            rl.close();
            try {
                const { tokens } = await oauth2Client.getToken(code);
                oauth2Client.setCredentials(tokens);

                // Save the token for future use
                fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2));
                console.log('Token saved to', tokenPath);
                process.exit(0);
            } catch (err) {
                console.error(
                    `Error retrieving Google access token: ${formatGoogleDriveError(err)}`
                );
                process.exit(1);
            }
        });
    } catch (error) {
        console.error(`Google authentication error: ${formatGoogleDriveError(error)}`);
        process.exit(1);
    }
}

// Run if this file is executed directly
if (require.main === module) {
    authenticateGoogle();
}

module.exports = { authenticateGoogle };
