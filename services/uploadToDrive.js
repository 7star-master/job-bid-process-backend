const fs = require('fs');
const { google } = require('googleapis');
const dotenv = require('dotenv');
const {
    getOAuthClientConfig,
    getOAuthToken,
    getServiceAccountCredentials,
} = require('./googleAuthConfig');
const {
    createSafeGoogleDriveError,
    formatGoogleDriveError,
} = require('./googleDriveErrors');

dotenv.config();

const SCOPES = ['https://www.googleapis.com/auth/drive'];
const ROOT_DRIVE_FOLDER_ID = process.env.ROOT_DRIVE_FOLDER_ID || null;

const cachedAuthClients = {
    service_account: null,
    oauth: null,
};

function getDriveAuthMode() {
    const mode = (process.env.GOOGLE_DRIVE_AUTH_MODE || 'auto').trim().toLowerCase();
    if (!['auto', 'service_account', 'oauth'].includes(mode)) {
        throw new Error(
            `Unsupported GOOGLE_DRIVE_AUTH_MODE "${mode}". Use auto, service_account, or oauth.`
        );
    }
    return mode;
}

async function authorizeServiceAccount() {
    if (cachedAuthClients.service_account) return cachedAuthClients.service_account;

    const credentials = getServiceAccountCredentials();

    const auth = new google.auth.GoogleAuth({
        credentials,
        scopes: SCOPES,
    });
    const authClient = await auth.getClient();
    cachedAuthClients.service_account = authClient;
    return authClient;
}

async function authorizeOAuth() {
    if (cachedAuthClients.oauth) return cachedAuthClients.oauth;

    const { clientId, clientSecret, redirectUri } = getOAuthClientConfig();
    const token = getOAuthToken();

    const oauth2Client = new google.auth.OAuth2(
        clientId,
        clientSecret,
        redirectUri
    );

    oauth2Client.setCredentials(token);
    cachedAuthClients.oauth = oauth2Client;
    return oauth2Client;
}

function getCandidateAuthModes() {
    const mode = getDriveAuthMode();
    if (mode === 'service_account') return ['service_account'];
    if (mode === 'oauth') return ['oauth'];
    return ['service_account', 'oauth'];
}

function isServiceAccountQuotaError(err) {
    const message = (err?.message || err?.cause?.message || '').toLowerCase();
    return message.includes('service accounts do not have storage quota');
}

function shouldFallbackFromServiceAccount(err) {
    const message = (err?.message || err?.cause?.message || '').toLowerCase();
    const status = err?.response?.status || err?.status;

    return (
        isServiceAccountQuotaError(err) ||
        [401, 403, 404].includes(status) ||
        message.includes('service account credentials missing') ||
        message.includes('service account client_email') ||
        message.includes('service account private_key') ||
        message.includes('invalid jwt') ||
        message.includes('invalid_grant')
    );
}

async function runDriveOperationWithFallback(operation, callback) {
    const authModes = getCandidateAuthModes();
    let lastError;

    for (const mode of authModes) {
        try {
            const auth = await authorize(mode);
            const drive = google.drive({ version: 'v3', auth });
            const value = await callback(drive, mode);
            return { value, mode };
        } catch (err) {
            lastError = err;
            const shouldTryNextMode =
                mode === 'service_account' &&
                authModes.includes('oauth') &&
                shouldFallbackFromServiceAccount(err);

            if (shouldTryNextMode) {
                console.warn(
                    `${operation} failed with service_account; trying oauth: ${formatGoogleDriveError(err)}`
                );
                continue;
            }

            throw createSafeGoogleDriveError(err, `${operation} failed (${mode})`);
        }
    }

    throw createSafeGoogleDriveError(lastError, `${operation} failed`);
}

/**
 * Authorize using the configured Google Drive auth mode.
 */
async function authorize(mode = getCandidateAuthModes()[0]) {
    try {
        if (mode === 'service_account') {
            return authorizeServiceAccount();
        }
        if (mode === 'oauth') {
            return authorizeOAuth();
        }
        throw new Error(`Unsupported Google Drive auth mode: ${mode}`);
    } catch (err) {
        throw createSafeGoogleDriveError(err, `Authorization failed (${mode})`);
    }
}

/**
 * Upload a file to Google Drive
 */
async function uploadFileToDrive(filePath, fileName, folderId = null) {
    if (!fs.existsSync(filePath)) {
        throw new Error(`Upload file not found: ${filePath}`);
    }

    const parentId = folderId || ROOT_DRIVE_FOLDER_ID;
    const fileSize = fs.statSync(filePath).size;

    if (!parentId) {
        throw new Error("Google Drive parent folder is missing. Set ROOT_DRIVE_FOLDER_ID or pass a folderId.");
    }

    const fileMetadata = {
        name: fileName,
        parents: [parentId],
    };

    console.log(`Uploading DOCX to Google Drive: ${fileName} (${fileSize} bytes)`);

    const authModes = getCandidateAuthModes();
    let lastError;

    for (const mode of authModes) {
        try {
            const auth = await authorize(mode);
            const drive = google.drive({ version: 'v3', auth });
            const media = {
                mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                body: fs.createReadStream(filePath),
            };

            const res = await drive.files.create({
                resource: fileMetadata,
                media,
                fields: 'id,name,webViewLink,mimeType,parents',
                supportsAllDrives: true,
            });

            const fileId = res.data.id;

            // Make file public using the same auth mode used for upload.
            await setFilePermission(fileId, mode);

            const publicDownloadLink = `https://drive.google.com/uc?id=${fileId}&export=download`;

            console.log(`Uploaded via Google Drive auth mode: ${mode}`);

            return {
                fileId,
                name: res.data.name,
                mimeType: res.data.mimeType,
                parents: res.data.parents,
                webViewLink: res.data.webViewLink,
                publicDownloadLink,
            };
        } catch (err) {
            lastError = err;
            console.error(`Upload error (${mode}): ${formatGoogleDriveError(err)}`);

            const shouldTryNextMode =
                mode === 'service_account' &&
                authModes.includes('oauth') &&
                shouldFallbackFromServiceAccount(err);

            if (!shouldTryNextMode) {
                throw createSafeGoogleDriveError(err, `DOCX upload failed (${mode})`);
            }
        }
    }

    throw createSafeGoogleDriveError(lastError, 'DOCX upload failed');
}

/**
 * Make file or folder public (anyone with link)
 */
async function setFilePermission(fileId, mode = null) {
    const createPermission = (drive) => drive.permissions.create({
        fileId,
        requestBody: {
            type: 'anyone',
            role: 'reader',
            allowFileDiscovery: false, // REQUIRED
        },
        supportsAllDrives: true,
    });

    if (!mode) {
        await runDriveOperationWithFallback('Setting Drive permission', createPermission);
        return;
    }

    try {
        const auth = await authorize(mode);
        const drive = google.drive({ version: 'v3', auth });
        await createPermission(drive);
    } catch (err) {
        throw createSafeGoogleDriveError(err, `Setting Drive permission failed (${mode})`);
    }
}

/**
 * Find a folder by name
 */
async function findDriveFolder(folderName, parentFolderId = null) {
    const parentId = parentFolderId || ROOT_DRIVE_FOLDER_ID;

    let query = `
        name='${folderName.replace(/'/g, "\\'")}'
        and mimeType='application/vnd.google-apps.folder'
        and trashed=false
    `;

    if (parentId) {
        query += ` and '${parentId}' in parents`;
    }

    const { value: res } = await runDriveOperationWithFallback(
        'Finding Drive folder',
        (drive) => drive.files.list({
            q: query,
            fields: 'files(id, webViewLink)',
            pageSize: 1,
            includeItemsFromAllDrives: true,
            supportsAllDrives: true,
        })
    );

    if (res.data.files.length) {
        return {
            folderId: res.data.files[0].id,
            folderLink: res.data.files[0].webViewLink,
        };
    }

    return null;
}

/**
 * Create a folder
 */
async function createDriveFolder(folderName, parentFolderId = null) {
    const parentId = parentFolderId || ROOT_DRIVE_FOLDER_ID;

    const { value: res, mode } = await runDriveOperationWithFallback(
        'Creating Drive folder',
        (drive) => drive.files.create({
            resource: {
                name: folderName,
                mimeType: 'application/vnd.google-apps.folder',
                ...(parentId && { parents: [parentId] }),
            },
            fields: 'id,webViewLink',
            supportsAllDrives: true,
        })
    );

    await setFilePermission(res.data.id, mode);

    return {
        folderId: res.data.id,
        folderLink: res.data.webViewLink,
    };
}

/**
 * Find or create folder
 */
async function findOrCreateDriveFolder(folderName, parentFolderId = null) {
    const existing = await findDriveFolder(folderName, parentFolderId);
    if (existing) return existing;
    return createDriveFolder(folderName, parentFolderId);
}

module.exports = {
    authorize,
    uploadFileToDrive,
    setFilePermission,
    findDriveFolder,
    createDriveFolder,
    findOrCreateDriveFolder,
};
