# NEXORA AI AGENT

A deployable Node.js dashboard for AI-assisted replies and official business messaging integrations.

## What is included

- Responsive dark digital dashboard.
- Admin sign-in.
- AI reply drafting (OpenAI API).
- Incoming WhatsApp Cloud API webhook.
- Outgoing WhatsApp Business messages.
- Incoming Facebook Page Messenger webhook.
- Outgoing Facebook Page Messenger messages.
- Message history in MongoDB (or temporary memory when no database is configured).
- Manual review before sending; automatic replies are OFF by default.
- Render deployment configuration and environment-variable template.

## Important platform limits

This project does **not** automate a personal WhatsApp account or a personal Facebook profile. Meta's supported integrations are WhatsApp Business Platform / Cloud API and Facebook Pages Messenger. Personal messages can be copied into the AI drafting box, reviewed, and used manually. Do not use unofficial session hijacking, scraping, or browser automation to bypass platform rules.

Meta access, permissions, app review, business verification, recipient consent, messaging windows and template rules may apply. An app deployment alone does not grant those permissions.

## Deploy on Render

1. Extract this ZIP.
2. Create a GitHub repository and upload the contents of this folder.
3. In Render, choose **New + → Web Service**, connect the repository.
4. Runtime: Node. Build command: `npm install`. Start command: `npm start`.
5. Add environment variables from `.env.example` in Render. At minimum set:
   - `ADMIN_EMAIL`
   - `ADMIN_PASSWORD` (use a unique strong password)
   - `SESSION_SECRET` (long random value)
   - `APP_URL` (your Render HTTPS service URL)
6. Add `MONGODB_URI` from your MongoDB Atlas database for persistent sessions and message history.
7. Deploy. Open the Render URL and sign in.

The `render.yaml` file can also be used as a Blueprint. Keep all tokens in Render environment variables; never commit `.env` to GitHub.

## Enable AI drafting

Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL=gpt-4o-mini`. AI drafting will then work from the dashboard. Without the key, the system returns a safe acknowledgement template for incoming messages.

## Connect WhatsApp Business

1. Create/configure a Meta developer app and add WhatsApp.
2. Set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_VERIFY_TOKEN` in Render.
3. In the WhatsApp configuration, set callback URL to:
   `https://YOUR-APP.onrender.com/webhook/whatsapp`
4. Use the exact same verify token as `WHATSAPP_VERIFY_TOKEN`.
5. Subscribe to the WhatsApp `messages` webhook field.
6. Use Meta's test number first. Add/verify a production business number and complete the required setup before live use.

## Connect Facebook Page Messenger

1. Create/configure a Meta developer app and add Messenger.
2. Set `FACEBOOK_PAGE_ACCESS_TOKEN`, `FACEBOOK_PAGE_ID`, `META_VERIFY_TOKEN`, and (recommended) `META_APP_SECRET`.
3. Set callback URL to:
   `https://YOUR-APP.onrender.com/webhook/facebook`
4. Use the same verify token as `META_VERIFY_TOKEN`.
5. Subscribe the Page/app to Messenger `messages` webhooks and grant the required Page permissions.
6. Standard access may only work with app-role testers/admins until the required Meta review and access approval is completed.

## Automatic replies

Automatic replies are disabled by default. After testing, set `AUTO_REPLY=true` only if you want incoming WhatsApp Business and Facebook Page messages to receive AI-generated replies automatically. Keep a human escalation path. Do not use AI to promise transactions or request passwords/verification codes.

## Test / troubleshooting

- `https://YOUR-APP.onrender.com/health` should return JSON with `ok: true`.
- If sign-in fails, check `ADMIN_EMAIL` and `ADMIN_PASSWORD` in Render.
- If AI drafting is unavailable, check `OPENAI_API_KEY`.
- If webhooks fail verification, ensure the callback URL and verify token match exactly.
- If outbound sends fail, inspect the API error displayed in the dashboard and check the relevant access token, permissions, recipient ID/phone number, and messaging policy.
- Render free services may sleep when idle; first request after sleep can take time.

## Security notes

- Use a long unique admin password and session secret.
- Use HTTPS hosting.
- Never share access tokens or commit them to GitHub.
- Rotate any token that is accidentally exposed.
- Add least-privilege Meta permissions and restrict admin access.
