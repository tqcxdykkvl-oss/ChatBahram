# How to put chatbahram online with one short link (Render)

The app runs as one service: the web interface and the API on the same port.
Images are saved in the database, so nothing is lost on redeploy.

## Steps

1. Open https://dashboard.render.com and sign in.
2. Click **New** then **Blueprint**.
3. Choose the GitHub repository `tqcxdykkvl-oss/ChatBahram` and the branch `freebuff/18db19fda2fb89b974a3e271`.
4. Render reads `render.yaml` and creates:
   - a web service named `chatbahram` → link `https://chatbahram.onrender.com`
   - a PostgreSQL database named `chatbahram-db`
5. Click **Apply**. Wait for the first build (about 5 to 10 minutes).
6. Open `https://chatbahram.onrender.com` and sign in with:
   - name: عليــش
   - password: 886

## Notes

- The free plan sleeps after 15 minutes without visitors. The first visit then takes about 1 minute.
- The free PostgreSQL database is deleted after 30 days. Upgrade the database before that date to keep the accounts.
- To move the local data, open the app, register the accounts again, or ask me to export the local database and import it.
