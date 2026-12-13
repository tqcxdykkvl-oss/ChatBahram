# Put chatbahram online with one short link (Render)

The app runs as one service: the web interface and the API share one port.
Images are saved in the database, so a redeploy keeps them.
The owner account is made on a new database: عليــش / 886.

## Your clicks (about 3)

1. Open https://render.com/deploy?repo=https://github.com/tqcxdykkvl-oss/ChatBahram
   or the Render dashboard, then **New** → **Blueprint**.
2. Allow Render to read the GitHub repository `tqcxdykkvl-oss/ChatBahram`, branch `main`.
3. Click **Apply**.

Render reads `render.yaml` in the repository root and creates:
- the web service `chatbahram` → `https://chatbahram.onrender.com`
- the database `chatbahram-db`, and gives its address to the service as `DATABASE_URL`

The first build takes about 5 to 10 minutes. The service then starts, makes the
tables, creates the owner account, and answers on the link.

## What the service does

- Build: install with pnpm, build the interface with `PORT=8080 BASE_PATH=/`, build the API.
- Start: `pnpm --filter @workspace/db run push-force` (makes tables if missing),
  then `node artifacts/api-server/dist/index.mjs`.

Check that the start command works on an empty database: the health route answers 200,
the page opens, and login with عليــش / 886 answers `"role":"owner"`.

## Limits of the free plan

- The app sleeps after 15 minutes with no visitors. The first visit then waits about one minute.
- The free database is deleted 30 days after it is made, with the accounts and images.
  Upgrade the database from free before that date to keep the data.
- If the name `chatbahram` is already used by another Render user, Render adds letters
  to the link. Change the `name` field in `render.yaml` and apply again.

## Docker (other hosts)

`chatbahram/Dockerfile` gives the same app in one container on port 10000.
