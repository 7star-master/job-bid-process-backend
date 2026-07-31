# Backend deployment

The backend must run from the included Dockerfile when PDF generation is
enabled. The `libreoffice-convert` npm package only calls LibreOffice; it does
not include the `soffice` executable. A native Node deployment that only runs
`npm install` will therefore generate a DOCX but skip its PDF.

## Build and run

Build with `bd-backend` as the Docker context (it is the repository root in the
backend's own Git repository):

```sh
docker build -t resume-builder-backend .
docker run --rm -p 5001:5001 --env-file .env resume-builder-backend
```

Committing the Dockerfile does not change an existing native Node deployment.
The hosting service must actually build and run this image. On Render, create
the service with **Language: Docker** and keep the Dockerfile path as
`./Dockerfile`. If the current service uses Render's native Node runtime, create
a Docker-backed replacement with the same environment variables and route
traffic to it after `/health` passes. If this checkout is deployed as a
monorepo, set the service root directory to `bd-backend`. Other container
platforms should use that same folder as their build context.

The image installs `libreoffice-writer`, which provides `/usr/bin/soffice`, and
font substitutes compatible with common Microsoft Word template fonts. The
image build deliberately checks `soffice --version` so a missing system package
fails the build instead of silently disabling PDFs at runtime.

## Runtime configuration

Provide production values for at least:

- `MONGODB_URI`
- `JWT_SECRET`
- `DEEPSEEK_API_KEY`
- `CORS_ORIGIN`

Set `ENABLE_WORKERS=true` only on the instance intended to consume resume jobs.
If the web service is scaled to multiple instances, either run a single
worker-enabled instance or use a dedicated worker service; every enabled
instance starts its own polling loop.

Google Drive upload is optional. Keep `UPLOAD_RESUMES_TO_DRIVE=false` unless the
selected authentication mode and all matching credentials are configured. Do
not copy `.env` or the local `key/` directory into the image; both are excluded
by `.dockerignore` and should be supplied through the platform's secret store.

## Verification

After deployment, verify the web process and the image dependency:

```sh
curl -fsS https://YOUR_BACKEND/health
soffice --version
```

Then generate one resume and confirm that both `.docx` and `.pdf` URLs are
present. The container filesystem is ephemeral on most platforms, so use a
persistent disk or external object storage if local `/resumes/...` URLs must
survive a restart.
