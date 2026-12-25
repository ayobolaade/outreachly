# Deploying Outreachly's backend to Koyeb (free, no card)

Backup option if Render isn't loading. Koyeb's free tier runs one persistent
Node service (not serverless) — same shape as Render, no code changes needed.

## Fastest path: Koyeb CLI

```bash
npm install -g @koyeb/cli
koyeb login

koyeb app init outreachly-api \
  --git github.com/<your-github-username>/<this-repo> \
  --git-branch main \
  --ports 3000:http \
  --routes /:3000 \
  --env NODE_ENV=production \
  --env PORT=3000 \
  --env APP_SECRET=<generate one: run `openssl rand -hex 32`> \
  --env ADMIN_EMAILS=olu.adedayolive@gmail.com \
  --env FIREBASE_PROJECT_ID=clarity-5f78d \
  --env FIREBASE_CONFIG_JSON='<paste the web app config object from Firebase console>'
```

That's it. Koyeb reads the `start` script from `package.json`
(`node --disable-warning=ExperimentalWarning server/index.js`) automatically,
so no Dockerfile or build config is needed.

## Or, without the CLI (web dashboard)

1. Sign up at koyeb.com (no card).
2. Create App → GitHub → pick this repo, branch `main`.
3. It detects Node automatically; leave the build/run command as default.
4. Add the same environment variables as above under "Environment variables".
5. Deploy. You get a `https://<name>.koyeb.app` URL — that's your backend URL
   for `netlify.toml`'s API redirect.

## Same caveat as Render

Free-tier storage isn't persistent across restarts/redeploys, so the SQLite
database resets occasionally. Fine for testing now; before real customers,
move to a small paid disk or a hosted database (e.g. Turso).
