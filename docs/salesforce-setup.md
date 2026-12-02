# Salesforce setup

One-time setup of a free **Developer Edition** org for this project.
Steps marked 👤 must be done by a human (account creation, passwords, approvals).

## 1. Org and CLI

1. 👤 Sign up at <https://developer.salesforce.com/signup>.
   - Use a real email (activation link goes there).
   - Username must look like an email and be globally unique, e.g. `you.terramark@demo.dev`.
2. Install the CLI: `npm install -g @salesforce/cli`
3. 👤 Log in as admin: `sf org login web --alias terramark-dev --set-default`
4. Check: `sf org display --target-org terramark-dev` (note the API version, use it in
   `salesforce/sfdx-project.json`).

Developer Edition limits that matter here: 2 full user licenses, ~5 MB data,
~15k API calls/24h.

## 2. Deploy metadata first

The permission set must exist before the integration user can use it.

```bash
cd salesforce
sf project deploy start --target-org terramark-dev
```

## 3. Users

License plan: the 2 full **Salesforce** licenses go to humans (admin + one sales rep, so
round-robin routing has two owners). The integration user runs on the free
**Salesforce Integration** license.

1. 👤 Setup → Users → New User → **integration user**.
   - License **Salesforce Integration**, profile **Minimum Access - API Only Integrations**.
   - Username e.g. `integration.terramark@demo.dev`.
   - Assign permission set license **Salesforce API Integration**, then permission set
     `Integration_API`.
2. 👤 Setup → Users → New User → **sales rep** (license Salesforce, profile Standard User).
   Used as a second routing target.
3. Put both human user Ids in the `routing_rules` seed (`sf data query --query "SELECT Id, Name FROM User WHERE IsActive = true"`).

## 4. Certificate for JWT Bearer

Generate outside the repo:

```bash
mkdir -p ~/.terramark && cd ~/.terramark
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout server.key -out server.crt -subj "/CN=terramark-lead-api"
```

`server.key` never leaves your machine/secret store. `server.crt` is uploaded to Salesforce.

## 5. External Client App (or Connected App)

New orgs favor **External Client Apps**; a classic Connected App works the same way if your org
still allows creating one.

1. 👤 Setup → External Client App Manager → New.
2. Enable OAuth. Callback URL `http://localhost:1717/OauthRedirect`.
   Scopes: `api`, `refresh_token, offline_access`.
3. Enable **JWT Bearer Flow**, upload `server.crt`.
4. Policies: *Permitted users = Admin approved users are pre-authorized*;
   add permission set `Integration_API`.
5. Copy the **Consumer Key** into `SF_CLIENT_ID`.

## 6. Verify

```bash
sf org login jwt --client-id "$SF_CLIENT_ID" --jwt-key-file ~/.terramark/server.key \
  --username integration.terramark@demo.dev --alias terramark-integration
sf data query --target-org terramark-integration --query "SELECT COUNT() FROM Lead"
```

Then fill `.env` (see `.env.example`), set `SALESFORCE_MODE=live`, and check `GET /health`:
`salesforce` should read `{ "mode": "live", "ok": true, "dailyApiRequestsRemaining": <n> }`.

> The `sf` CLI needs **Node 22+** (`nvm use 22`); the API itself runs on Node 20.
> Deploying also creates the `Lead_Consent_Admin` permission set; assign it to the humans who
> should see the consent fields: `sf org assign permset --name Lead_Consent_Admin --target-org terramark-dev`.

## 7. Callouts back to the API (milestone M4)

Salesforce can only call a public HTTPS URL.

1. Run a tunnel to the local API, e.g. `cloudflared tunnel --url http://localhost:3000`.
2. 👤 Setup → Named Credentials: create External Credential + Named Credential `Lead_Api`
   pointing at the tunnel URL. Grant the External Credential principal to the users that
   trigger the Apex (admin for the demo).
3. The HMAC secret for `/webhooks/conversions` must match `WEBHOOK_SECRET_SALESFORCE`
   (mechanism documented in the ADR written during M4).

## Troubleshooting

| Error | Likely cause |
|---|---|
| `user hasn't approved this consumer` | Integration user lacks the permission set on the app's policies |
| `invalid_grant: audience is invalid` | `SF_LOGIN_URL` wrong (use `https://login.salesforce.com` for Developer Edition) |
| `invalid_client_id` | App not propagated yet (wait a few minutes) or wrong consumer key |
| `INVALID_FIELD` on upsert | Metadata not deployed or field-level security missing in `Integration_API` |
