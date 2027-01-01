// Loads and validates every environment variable once, at startup.
// This is the ONLY file in the codebase that reads process.env.
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";

const optionalString = z
  .string()
  .trim()
  .transform(v => (v === "" ? undefined : v))
  .optional();

const optionalUrl = z
  .string()
  .trim()
  .transform(v => (v === "" ? undefined : v))
  .pipe(z.url().optional())
  .optional();

const EnvSchema = z.object({
  // App
  REDIS_URL: optionalUrl.refine(value => !value || /^rediss?:\/\//i.test(value), "Use a redis:// or rediss:// URL."),
  REDIS_CACHE_NAMESPACE: z.string().trim().min(1).max(100).optional(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  // The company website: may call the public "Trusted Local Pros" routes only (no cookies).
  WEBSITE_ORIGINS: z.string().default("https://spacematchinc.com,https://www.spacematchinc.com"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  API_URL: z.url().default("http://localhost:4000"),
  // Public URL of the Hub web app (links in emails, e.g. "Open help requests").
  APP_URL: z.url().default("http://localhost:5173"),

  // Database (filled in during the database step)
  DATABASE_URL: optionalUrl,
  DIRECT_DATABASE_URL: optionalUrl,
  // Kohda's admin database tool (modules/admin-db): the limited kohda_admin login, never the owner. Empty = off.
  ADMIN_DB_URL: optionalUrl,
  // The Coding desk's test database (the one previews use). The live backend reads it on Reject, to undo what a
  // rejected task's preview added there. Empty = that clean-up is skipped.
  PREVIEW_DATABASE_URL: optionalUrl,

  // Storage (Supabase Storage through its S3-compatible API; works the same with Cloudflare R2)
  STORAGE_S3_ENDPOINT: optionalUrl,
  STORAGE_S3_REGION: z.string().default("us-east-1"),
  STORAGE_S3_ACCESS_KEY_ID: optionalString,
  STORAGE_S3_SECRET_ACCESS_KEY: optionalString,
  STORAGE_BUCKET: z.string().default("hub-files"),

  // Auth
  AUTH_SECRET: optionalString.refine(v => v === undefined || v.length >= 32, {
    message: "AUTH_SECRET must be at least 32 characters",
  }),

  REEL_TEST_PAYMENTS: z.enum(["true", "false"]).optional(),
  REEL_ZELLE_RECIPIENT: optionalString,
  REEL_PAYMENT_CONFIRMERS: z.string().default(""),
  REEL_PAYMENT_ALERT_EMAIL: optionalString,
  REEL_DRIVE_SERVICE_ACCOUNT: optionalString,
  REEL_DRIVE_PRIVATE_KEY: optionalString,
  REEL_DRIVE_FOLDERS: z.string().default("{}"),
  REEL_SCRIBE_KEY: optionalString,
  ANTHROPICS_API_KEY: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  REEL_ANTHROPIC_MODEL: z.string().trim().min(1).default("claude-haiku-4-5"),
  // Jarvis, the Hub assistant (assistant module). Its own key, so the reel planner choice isn't affected;
  // falls back to ANTHROPIC_API_KEY.
  ASSISTANT_ANTHROPIC_API_KEY: optionalString,
  ASSISTANT_MODEL: z.string().trim().min(1).default("claude-opus-5-5"),
  ASSISTANT_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
  /** Questions per person per day (Chicago day). */
  ASSISTANT_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(60),
  // Read-aloud voice (ElevenLabs, same key as Voice Fill). Default: "George", a stock ElevenLabs voice.
  ASSISTANT_VOICE_ID: z.string().trim().min(1).default("JBFqnCBsd6RMkjVDRZzb"),
  ASSISTANT_TTS_MODEL: z.string().trim().min(1).default("eleven_flash_v2_5"),
  // Kohda singing (POST /assistant/audio mode "sing"): ElevenLabs Music needs a paid plan, so it has its own key.
  // Unset = Kohda can only speak (text-to-speech with ELEVEN_LABS_API_KEY).
  ELEVEN_LABS_MUSIC_KEY: optionalString,
  ELEVEN_LABS_MUSIC_MODEL: z.string().trim().min(1).default("music_v1"),
  // Kohda: the assistant as its own FastAPI service (kohda/). When both are set, /assistant/* goes to Kohda.
  KOHDA_URL: optionalString,
  KOHDA_SERVICE_KEY: optionalString,
  // Standalone Kohda's web address (its API is under /api there): Admin › Kohda › Onboard. In development it defaults to
  // http://localhost:5174.
  KOHDA_APP_URL: optionalUrl,
  KOHDA_CONNECT_KEY: z.string().trim().min(32).optional(),
  // Coding desk (coding module, admins only): the AI works in Anthropic's cloud, the backend writes to GitHub.
  // Agent + environment ids come from `npm run coding:setup`.
  CODING_ANTHROPIC_API_KEY: optionalString,
  CODING_AGENT_ID: optionalString,
  CODING_ENVIRONMENT_ID: optionalString,
  /** Used by the backend only: branches, pull requests, merging. */
  CODING_GITHUB_TOKEN: optionalString,
  /** Read-only: the AI's machine clones the repos with it, so it can never push. */
  CODING_GITHUB_READ_TOKEN: optionalString,
  CODING_FRONTEND_REPO: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/).default("AI-Realestate-Intelligent-Seller/hub-spacematch-frontend"),
  CODING_BACKEND_REPO: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/).default("AI-Realestate-Intelligent-Seller/hub-spacematch-backend"),
  CODING_KOHDA_REPO: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/).default("AI-Realestate-Intelligent-Seller/kohda-agent"),
  /** Render's deploy hook for Kohda (Render › Kohda › Settings › Deploy Hook): called after Approve merges a Kohda change. */
  CODING_KOHDA_DEPLOY_HOOK: optionalString,
  /** The team in Vercel's preview addresses (…-<team>.vercel.app). */
  // One-click previews (coding.preview.ts). Shared secret for the sign-in ticket: set it here AND as
  // PREVIEW_DESK_PREVIEW_SECRET in the backend's Vercel Preview settings (same value). Any long random string.
  DESK_PREVIEW_SECRET: optionalString,
  // hub-spacematch-frontend › Settings › Deployment Protection › Protection Bypass for Automation (skips Vercel's login).
  CODING_PREVIEW_BYPASS: optionalString,
  CODING_VERCEL_TEAM: z.string().trim().min(1).default("linchpinglobaldev-1894s-projects"),
  GITHUB_API_URL: z.url().default("https://api.github.com"),
  // Listing "Neighborhood & marketing plan": OpenAI models (OPENAI_KEY). The write-up model, and a cheaper one
  // for the web-research searches.
  LISTING_PLAN_MODEL: z.string().trim().min(1).default("gpt-5.5"),
  LISTING_PLAN_RESEARCH_MODEL: z.string().trim().min(1).default("gpt-5.4-mini"),
  // "Talk it in" on the CMA and lease forms: Gemini model that turns the transcript into form fields.
  // Live transcription uses the ElevenLabs key (ELEVEN_LABS_API_KEY, shared with Reel Studio).
  VOICE_FILL_MODEL: z.string().trim().min(1).default("gemini-flash-lite-latest"),
  // Tried in order when that model is busy (Gemini answers 503 "high demand" at peak times). Comma-separated.
  VOICE_FILL_FALLBACK_MODELS: z.string().trim().default("gemini-3.5-flash-lite,gemini-flash-latest"),
  // CMA portal data (Zillow, Redfin, Realtor.com through Firecrawl, one page each). "basic" proxy = 1 credit a
  // page; a portal that blocks basic is reported, never retried with the 5-credit stealth proxy.
  CMA_PORTALS: z.string().trim().default("zillow,redfin,realtor"),
  CMA_PORTAL_PROXY: z.enum(["basic", "auto", "stealth"]).default("basic"),
  CMA_PORTAL_CACHE_HOURS: z.coerce.number().min(0).max(24 * 30).default(72),
  // Older "Queued" CMA requests moved to the CMA Builder per cron run (every 30 minutes); 0 = only on demand.
  CMA_REQUEST_DISPATCH: z.coerce.number().int().min(0).max(25).default(2),
  CMA_PORTAL_PHOTOS: z.coerce.number().int().min(0).max(100).default(60),
  // "false" turns off the Firecrawl search that finds portal links nobody pasted (about 2 credits per CMA).
  CMA_PORTAL_SEARCH: z.enum(["true", "false"]).default("true"),
  // Lob (print + mail postcards, "Mail it for me"). Secret key: test_… renders proofs and pretends to mail
  // (free, nothing printed); live_… prints and mails for real. Proofs always use a test key: set
  // LOB_TEST_SECRET_KEY too once LOB_SECRET_KEY is the live one.
  LOB_SECRET_KEY: optionalString,
  LOB_TEST_SECRET_KEY: optionalString,
  // People's own Lob accounts (Settings › App connections). "false" = only test runs, also with their live key.
  LOB_OWN_ACCOUNTS_LIVE: z.enum(["true", "false"]).default("true"),
  // Seller lists from Cook County public records: optional free app token (raises the data portal's rate limit).
  COOK_COUNTY_APP_TOKEN: optionalString,
  // Google AI Studio key for Gemini (https://aistudio.google.com/apikey).
  GEMINI_API_KEY: optionalString,
  // Reels: Gemini models that write the transcript when ElevenLabs can't (no credits, an outage). Tried in order.
  REEL_TRANSCRIBE_MODELS: z.string().trim().default("gemini-flash-lite-latest,gemini-3.5-flash-lite,gemini-flash-latest"),
  // Kohda's image editing and making (POST /assistant/images): providers in order (the next is the backup when one
  // can't, e.g. no quota), then each provider's models, tried in order (a missing one is skipped).
  IMAGE_PROVIDERS: z.string().trim().default("openai,gemini"),
  OPENAI_IMAGE_MODELS: z.string().trim().default("gpt-image-2"),
  // low | medium | high | auto: higher looks better and costs more.
  OPENAI_IMAGE_QUALITY: z.enum(["low", "medium", "high", "auto"]).default("medium"),
  GEMINI_IMAGE_MODELS: z.string().trim().default("gemini-2.5-flash-image,gemini-3-pro-image-preview"),
  // Fish Audio: free voice cloning + text-to-speech for "My voice" (reels are dubbed sentence by sentence).
  FISH_API_KEY: optionalString,
  FISH_MODEL: z.string().trim().min(1).default("s2.1-pro-free"),
  // Which service clones "My voice": fish (free) or elevenlabs (re-voices the recording; needs Starter). Default: fish if its key is set.
  VOICE_CLONE_PROVIDER: z.enum(["fish", "elevenlabs"]).optional(),
  // OpenAI edit planner. REEL_PLANNER_KEY, OPENAI_API_KEY or OPENAI_KEY all work.
  REEL_PLANNER_KEY: optionalString,
  OPENAI_API_KEY: optionalString,
  OPENAI_KEY: optionalString,
  REEL_PLANNER_MODEL: z.string().trim().min(1).default("gpt-5.4-mini"),
  // Optional admin keys, only for Admin › Settings › API keys to show what each account spent this month.
  ANTHROPIC_ADMIN_KEY: optionalString,
  OPENAI_ADMIN_KEY: optionalString,
  HUB_VERCEL_TOKEN: optionalString,
  HUB_VERCEL_PROJECT_ID: optionalString,
  HUB_VERCEL_TEAM_ID: optionalString,
  // Which planner edits reels when both keys are set: "openai" or "anthropic" (default: anthropic if its key is set).
  REEL_PLANNER: z.enum(["openai", "anthropic"]).optional(),

  GOOGLE_OAUTH_CLIENT_ID: optionalString,
  GOOGLE_OAUTH_CLIENT_SECRET: optionalString,

  // Mailbox the Hub reads for forwarded Zillow "Daily Listing Report" emails (IMAP; for Gmail use an app password).
  REPORTS_IMAP_HOST: z.string().trim().min(1).default("imap.gmail.com"),
  REPORTS_IMAP_PORT: z.coerce.number().int().positive().default(993),
  REPORTS_IMAP_USER: optionalString,
  REPORTS_IMAP_PASSWORD: optionalString,
  REPORTS_IMAP_MAILBOX: z.string().trim().min(1).default("INBOX"),
  // "Connect to Zillow" (listing.zillow.ts, stealth mode only). Proxy URL, e.g. a residential gateway:
  // http://USER:PASS@gate.provider.com:7000 . "{session}" anywhere in it is replaced by a new random id each
  // attempt (sticky-session providers give a new IP per session id). Empty = direct connection.
  ZILLOW_PROXY_URL: optionalString,
  // "Connect to Zillow" attempts when Zillow shows a bot check (each attempt: fresh browser context + new proxy session).
  ZILLOW_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(6).default(3),
  // Firecrawl (integrations/firecrawl): fetches public pages through Firecrawl's proxies. When the key is set,
  // "Connect to Zillow" uses it instead of the proxy + disguised browser. Each read uses Firecrawl credits.
  FIRECRAWL_API_KEY: optionalString,
  FIRECRAWL_API_URL: z.url().default("https://api.firecrawl.dev"),
  // basic = cheapest; stealth = more credits, gets past most bot walls; auto = basic, then stealth only if blocked.
  FIRECRAWL_PROXY: z.enum(["basic", "stealth", "auto"]).default("auto"),
  GOOGLE_OAUTH_REDIRECT_URI: optionalString.pipe(z.url().optional()),
  // Google Drive "Agent Videos" (modules/drive): same Google OAuth client as above. The Picker (agents choose a
  // video from their own Drive) needs a browser API key and the Cloud project number.
  GOOGLE_PICKER_API_KEY: optionalString,
  GOOGLE_PICKER_APP_ID: optionalString,
  DRIVE_ROOT_FOLDER_NAME: z.string().trim().min(1).default("Agent Videos"),

  // Email (any SMTP provider; Hostinger defaults)
  // Accepts "smtp.gmail.com" and also tolerates "http://smtp.gmail.com/" (scheme and slashes are stripped).
  SMTP_HOST: z
    .string()
    .default("smtp.hostinger.com")
    .transform(v => v.trim().replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "")),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  // "true" = TLS from the start (port 465). "false" = STARTTLS (port 587). Empty = decide from the port.
  SMTP_SECURE: z
    .enum(["true", "false", ""])
    .optional()
    .transform(v => (v === "true" ? true : v === "false" ? false : undefined)),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: optionalString,
  // Accepted alternative names (same meaning): SMTP_PASSWORD = SMTP_PASS, SMTP_FROM = MAIL_FROM, SMTP_SSL = SMTP_SECURE.
  SMTP_PASSWORD: optionalString,
  SMTP_FROM: optionalString,
  SMTP_SSL: z
    .enum(["true", "false", ""])
    .optional()
    .transform(v => (v === "true" ? true : v === "false" ? false : undefined)),
  MAIL_REPLY_TO: optionalString,
  // off = write emails to the log instead of sending. live = send through SMTP.
  MAIL_MODE: z.enum(["off", "live"]).default("off"),

  // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" to /api/v1/cron/*. Required in production.
  CRON_SECRET: optionalString,

  // CMA builder (Viktor's queue worker, later our own): sent as the "x-worker-key" header to /api/v1/cma-worker/*.
  CMA_WORKER_KEY: optionalString,

  // CMA Builder (listing-based CMAs; see src/modules/cma-builder and docs in backend/CMA_BUILDER.md).
  // Browser sources the broker has confirmed it may automate (comma-separated adapter ids, e.g. "mred").
  // Empty = no live browser source runs, whatever credentials are set.
  CMA_BROWSER_AUTHORIZED_SOURCES: z.string().default(""),
  CMA_MRED_USERNAME: optionalString,
  CMA_MRED_PASSWORD: optionalString,
  CMA_BROWSER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  CMA_BROWSER_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(900_000).default(180_000),
  // Optional: a Chromium binary to use instead of Playwright's download.
  CMA_BROWSER_EXECUTABLE: optionalString,
  // "true" = offer the clearly labelled local fixture source (never in production).
  // PDF/PowerPoint exports: "inline" renders in the API request (Vercel, serverless Chromium);
  // "worker" leaves them to the separate worker process (npm run worker).
  CMA_MAPBOX_ACCESS_TOKEN: optionalString,
  CMA_MAP_TILE_URL: optionalString,
  CMA_MAP_TILE_ATTRIBUTION: optionalString,
  CMA_EXPORT_MODE: z.enum(["inline", "worker"]).default("inline"),
  CMA_DEV_FIXTURES: z.enum(["true", "false", ""]).optional().transform(v => v === "true"),
  RENTCAST_API_KEY: optionalString,
  RENTCAST_API_URL: z.url().default("https://api.rentcast.io/v1"),
  // Weekly refresh: tell the agent when the estimate moves at least this many percent.
  CMA_REFRESH_THRESHOLD_PCT: z.coerce.number().min(0.5).max(50).default(3),
  CMA_WORKER_POLL_MS: z.coerce.number().int().min(1000).max(60_000).default(5000),
  CMA_PROPERTY_RESEARCH_CACHE_HOURS: z.coerce.number().int().min(0).max(720).default(168),
  // The CMA worker as its own service (e.g. on Render). API side: its public URL, so new jobs wake it at once.
  // Both sides: the shared secret for its /wake endpoint. Worker side: the port its /health + /wake server
  // listens on (unset = no HTTP server, e.g. `npm run worker` next to a local API on PORT).
  CMA_WORKER_URL: optionalUrl,
  CMA_WORKER_SECRET: optionalString,
  CMA_WORKER_PORT: z.preprocess(v => (typeof v === "string" && v.trim() === "" ? undefined : v), z.coerce.number().int().min(1).max(65535).optional()),

  // SpaceMatch Reels service (social video views: Instagram, YouTube, TikTok, Facebook). See its HUB_INTEGRATION.md.
  REELS_API_URL: z.url().default("https://spacematch-backend.vercel.app/v1"),
  REELS_API_KEY: optionalString,

  // Web Push (browser/phone notifications). Generate once: npx web-push generate-vapid-keys
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  VAPID_SUBJECT: z.string().default("mailto:team@spacematchinc.com"),

  // Lofty CRM, read-only (finds a listing's seller among Michael's Lofty leads; never writes).
  LOFTY_API_KEY: optionalString,
  LOFTY_API_URL: z.url().default("https://api.lofty.com"),
  // MLS Grid (licensed MRED feed, read-only) for the hot sheet and MRED lookups. A token saved in Admin › Settings › MRED MLS
  // wins; with neither, they wait.
  MLS_GRID_TOKEN: optionalString,
  MLS_GRID_URL: z.url().default("https://api.mlsgrid.com/v2"),
  MLS_GRID_SYSTEM: z.string().trim().min(1).default("mred"),
  // Follow Up Boss: agents connect their own FUB with their own key (Settings). These are optional and only
  // identify the Hub to FUB if SpaceMatch registers as a FUB "system" (X-System / X-System-Key headers).
  FUB_SYSTEM: optionalString,
  FUB_SYSTEM_KEY: optionalString,
  // dotloop (read-only for now): each agent connects their own dotloop in Settings (OAuth). Client id/secret
  // come from dotloop after the API application is approved (dotloop.com/developers).
  DOTLOOP_CLIENT_ID: optionalString,
  DOTLOOP_CLIENT_SECRET: optionalString,
  // Must match the redirect URL registered with dotloop. Default: APP_URL + /api/v1/dotloop/callback.
  DOTLOOP_REDIRECT_URI: optionalUrl,
  // Canva (Connect API): each agent connects their own Canva in Settings › App connections (OAuth with PKCE).
  // Client id/secret come from the Canva Developer Portal (Your integrations). The redirect URL registered there
  // must be CANVA_REDIRECT_URI, by default APP_URL + /api/v1/canva/callback. CANVA_SCOPES must be scopes the
  // integration has turned on.
  CANVA_CLIENT_ID: optionalString,
  CANVA_CLIENT_SECRET: optionalString,
  CANVA_REDIRECT_URI: optionalUrl,
  CANVA_SCOPES: z.string().trim().default("profile:read design:meta:read design:content:read design:content:write asset:read asset:write"),
  CANVA_AUTH_URL: z.url().default("https://www.canva.com/api/oauth/authorize"),
  CANVA_API_URL: z.url().default("https://api.canva.com/rest"),
  // Zenlist and Giraffe360 (partner OAuth, ready for when their partner access is approved): each agent connects
  // their own account in Settings › App connections. Off until client id, secret, authorize URL and token URL are
  // all set. Redirect URL by default APP_URL + /api/v1/<zenlist|giraffe360>/callback. The profile path (on the API
  // URL) names the signed-in account; the revoke URL ends the Hub's access on disconnect. Both optional.
  ZENLIST_CLIENT_ID: optionalString,
  ZENLIST_CLIENT_SECRET: optionalString,
  ZENLIST_AUTH_URL: optionalUrl,
  ZENLIST_TOKEN_URL: optionalUrl,
  ZENLIST_REVOKE_URL: optionalUrl,
  ZENLIST_API_URL: optionalUrl,
  ZENLIST_PROFILE_PATH: optionalString,
  ZENLIST_SCOPES: z.string().trim().default(""),
  ZENLIST_REDIRECT_URI: optionalUrl,
  GIRAFFE360_CLIENT_ID: optionalString,
  GIRAFFE360_CLIENT_SECRET: optionalString,
  GIRAFFE360_AUTH_URL: optionalUrl,
  GIRAFFE360_TOKEN_URL: optionalUrl,
  GIRAFFE360_REVOKE_URL: optionalUrl,
  GIRAFFE360_API_URL: optionalUrl,
  GIRAFFE360_PROFILE_PATH: optionalString,
  GIRAFFE360_SCOPES: z.string().trim().default(""),
  GIRAFFE360_REDIRECT_URI: optionalUrl,
  // GitHub (Settings › App connections): each admin connects their own GitHub account through one GitHub OAuth App
  // (GitHub › Settings › Developer settings › OAuth Apps, or the organization's). Its callback URL must be
  // GITHUB_OAUTH_REDIRECT_URI, by default APP_URL + /api/v1/github/callback.
  GITHUB_OAUTH_CLIENT_ID: optionalString,
  GITHUB_OAUTH_CLIENT_SECRET: optionalString,
  GITHUB_OAUTH_REDIRECT_URI: optionalUrl,
  // Stripe "Pay by card" (Checkout). The key Michael pastes in Settings wins; these are the fallback.
  // Use a restricted key (rk_…) with only Checkout Sessions: Write. The webhook secret (whsec_…) comes from
  // the Stripe dashboard endpoint or `stripe listen`; without it payments still confirm on return + re-checks.
  STRIPE_RESTRICTED_KEY: optionalString,
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  // Slack app (Coding desk in Slack): Bot User OAuth Token (xoxb-…) and Signing Secret, from api.slack.com/apps.
  // SLACK_BOT_TOKEN connects one workspace by hand. These are for the Hub's old bot only: "Add to Slack" is Kohda's now
  // (Admin › Kohda), with the keys kept in Kohda.
  SLACK_BOT_TOKEN: optionalString,
  SLACK_SIGNING_SECRET: optionalString,
  SLACK_CLIENT_ID: optionalString,
  SLACK_CLIENT_SECRET: optionalString,
  // "Your CMA / Reel is ready" as a Slack DM from Kohda's bot (modules/slack/slack.results.ts).
  SLACK_RESULTS: z.enum(["on", "off"]).default("on"),
  // New Leads reply alerts (email + push). Off unless "on", so local tests never email the team.
  NEW_LEADS_ALERTS: z.enum(["on", "off"]).default("off"),
  // Who gets them (comma-separated). Default: Michael, Cristina (smm@), Anthony (tc@).
  NEW_LEADS_ALERT_EMAILS: z.string().default("michael@spacematchinc.com,smm@spacematchinc.com,tc@spacematchinc.com"),
  // New-lead forms not marked contacted within 1 hour are escalated to these people (comma-separated).
  FORM_ESCALATION_TO: z.string().default("michael@spacematchinc.com,smm@spacematchinc.com"),
  // Listing ad cards (Your ad campaigns). Each feed is skipped until its keys are set.
  // Google Analytics 4 (website card): a service account added as Viewer on the property.
  // Leave GA_SERVICE_ACCOUNT / GA_PRIVATE_KEY empty to reuse REEL_DRIVE_SERVICE_ACCOUNT / REEL_DRIVE_PRIVATE_KEY.
  GA_PROPERTY_ID: z.string().regex(/^\d+$/).default("557186005"),
  GA_SERVICE_ACCOUNT: optionalString,
  GA_PRIVATE_KEY: optionalString,
  // Meta Ads (Instagram / Facebook card): system-user token with ads_read.
  META_ADS_ACCESS_TOKEN: optionalString,
  META_ADS_ACCOUNT_ID: z.string().regex(/^act_\d+$/).default("act_1658554918209535"),
  // Google Ads (Google card): developer token + OAuth client + refresh token of a user with access.
  GOOGLE_ADS_DEVELOPER_TOKEN: optionalString,
  GOOGLE_ADS_CLIENT_ID: optionalString,
  GOOGLE_ADS_CLIENT_SECRET: optionalString,
  GOOGLE_ADS_REFRESH_TOKEN: optionalString,
  GOOGLE_ADS_CUSTOMER_ID: z.string().regex(/^\d+$/).default("3515024496"),
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: optionalString, // manager (MCC) id, digits only, if access is through one
  GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d+$/).default("v21"),
  // New Leads: start a CMA automatically when a seller lead texts back asking for a value (max 5 a day).
  // Off unless "on" (each CMA uses Firecrawl/OpenAI credits). The Order CMA button works either way.
  NEW_LEADS_AUTO_CMA: z.enum(["on", "off"]).default("off"),
  // Whose name goes on New Leads CMAs (an active Hub user).
  NEW_LEADS_CMA_AGENT: z.email().default("michael@spacematchinc.com"),
  // Growth Score monthly emails (ranking to GROWTH_REPORT_TO + each agent's card). Off unless "on".
  GROWTH_EMAILS: z.enum(["on", "off"]).default("off"),
  GROWTH_REPORT_TO: z.email().default("michael@spacematchinc.com"),
  // 90-day plan Monday email (each agent in their first 90 days: this week's tasks). Off unless "on".
  GROWTH_PLAN_EMAILS: z.enum(["on", "off"]).default("off"),
  // Follow-up reminders from the Home "Today" (Lofty, read-only): ~8am list + ~5pm nudge per agent,
  // and a morning team summary. "push" = phone/browser only, "on" = push + email. Off by default.
  FOLLOWUP_REMINDERS: z.enum(["on", "push", "off"]).default("off"),
  // Who gets the morning team summary (comma-separated).
  FOLLOWUP_SUMMARY_TO: z.string().default("michael@spacematchinc.com"),

  // YouTube Data API v3 (finds a listing's Short on the brokerage channel and reads its views).
  YOUTUBE_API_KEY: optionalString,
  YOUTUBE_UPLOADS_PLAYLIST: z.string().default("UUg4SCyhsx-9tsHUBrHNuxsA"),

  // Accounts: comma-separated email domains allowed to sign up. Nobody else can create an account.
  AUTH_ALLOWED_DOMAINS: z.string().default("linchpin.net"),
  // Seed only: who becomes admin / ops when they first sign up (comma-separated emails).
  SEED_ADMIN_EMAILS: z.string().default(""),
  SEED_OPS_EMAILS: z.string().default(""),
  SEED_DEV_EMAILS: z.string().default(""),
});

export type Env = z.infer<typeof EnvSchema>;

/**
 * Vercel preview deployments (a Coding desk branch, before it's approved) must never touch live data or send anything.
 * So in a preview the normal variables are ignored: only PREVIEW_* ones count (PREVIEW_DATABASE_URL → DATABASE_URL),
 * which point at the test database. Everything not set that way (email, Stripe, Lofty…) is simply off.
 */
export function previewValues(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const values: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  for (const [name, value] of Object.entries(source)) if (name.startsWith("PREVIEW_")) values[name.slice("PREVIEW_".length)] = value;
  const host = source.VERCEL_BRANCH_URL || source.VERCEL_URL;
  if (host) {
    values.API_URL ??= `https://${host}`;
    values.APP_URL ??= `https://${host}`;
  }
  // Sign-in on previews needs a secret of its own; derived, so there is one thing less to set up.
  if (!values.AUTH_SECRET && values.DATABASE_URL) values.AUTH_SECRET = createHash("sha256").update(`preview:${values.DATABASE_URL}`).digest("hex");
  return values;
}

function loadEnv(): Env {
  const values = process.env.VERCEL_ENV === "preview" ? previewValues(process.env) : { ...process.env };
  values.REEL_SCRIBE_KEY = values.ELEVEN_LABS_API_KEY?.trim() || values.REEL_SCRIBE_KEY?.trim() || values.ELEVENLABS_API_KEY?.trim();
  if (!values.REEL_SCRIBE_KEY && values.NODE_ENV !== "production") {
    // The ElevenLabs CLI can write its key to the workspace root.
    try {
      const workspaceEnv = parseDotenv(readFileSync(new URL("../../../.env", import.meta.url), "utf8"));
      values.REEL_SCRIBE_KEY = workspaceEnv.ELEVEN_LABS_API_KEY?.trim() || workspaceEnv.ELEVENLABS_API_KEY?.trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const parsed = EnvSchema.safeParse(values);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map(i => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    // Fail fast: a misconfigured server should not start at all.
    console.error(`Invalid environment configuration:\n${problems}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env = loadEnv();
/** True on a Vercel preview deployment (test data only). */
export const isPreview = process.env.VERCEL_ENV === "preview";

// Never allow preview deployments to manage production secrets.
export const productionKeyWriter = process.env.VERCEL_ENV === "production" &&
  env.HUB_VERCEL_TOKEN && env.HUB_VERCEL_PROJECT_ID && env.HUB_VERCEL_TEAM_ID &&
  (!process.env.VERCEL_PROJECT_ID || process.env.VERCEL_PROJECT_ID === env.HUB_VERCEL_PROJECT_ID)
  ? { token: env.HUB_VERCEL_TOKEN, project: env.HUB_VERCEL_PROJECT_ID, team: env.HUB_VERCEL_TEAM_ID }
  : null;

export const providerVariables = {
  openai: env.REEL_PLANNER_KEY ? "REEL_PLANNER_KEY" : env.OPENAI_API_KEY || !env.OPENAI_KEY ? "OPENAI_API_KEY" : "OPENAI_KEY",
  anthropic: env.ASSISTANT_ANTHROPIC_API_KEY ? "ASSISTANT_ANTHROPIC_API_KEY" : env.ANTHROPICS_API_KEY ? "ANTHROPICS_API_KEY" : "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  elevenlabs: process.env.ELEVEN_LABS_API_KEY?.trim() ? "ELEVEN_LABS_API_KEY" :
    process.env.REEL_SCRIBE_KEY?.trim() || !process.env.ELEVENLABS_API_KEY?.trim() ? "REEL_SCRIBE_KEY" : "ELEVENLABS_API_KEY",
};
