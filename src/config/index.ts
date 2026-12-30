// Typed, grouped configuration. Modules import `config`, never process.env.
import { env, isPreview } from "./env.js";

/** "a@x.com, b@y.com" or '"a@x.com", "b@y.com"' or '["a@x.com"]' → ["a@x.com", "b@y.com"]. */
function splitList(value: string): string[] {
  return value
    .replace(/^\s*\[|\]\s*$/g, "")
    .split(",")
    .map(v => v.trim().replace(/^["']+|["']+$/g, "").trim().toLowerCase())
    .filter(Boolean);
}

/** A partner's OAuth app (Zenlist, Giraffe360): on once client id, secret, authorize and token URLs are set. */
function partnerOAuth(c: {
  clientId?: string; clientSecret?: string; authUrl?: string; tokenUrl?: string; revokeUrl?: string;
  apiUrl?: string; profilePath?: string; scopes: string; redirectUri?: string;
}) {
  return {
    ...c,
    apiUrl: c.apiUrl?.replace(/\/+$/, ""),
    get isConfigured(): boolean {
      return Boolean(this.clientId && this.clientSecret && this.authUrl && this.tokenUrl);
    },
  };
}

const anthropicKey = env.ANTHROPICS_API_KEY ?? env.ANTHROPIC_API_KEY;
const openaiKey = env.REEL_PLANNER_KEY ?? env.OPENAI_API_KEY ?? env.OPENAI_KEY;
/** The reel edit planner in use: REEL_PLANNER when its key is set, else Anthropic, else OpenAI. */
const planner: "anthropic" | "openai" | null =
  env.REEL_PLANNER === "openai" && openaiKey ? "openai"
  : env.REEL_PLANNER === "anthropic" && anthropicKey ? "anthropic"
  : anthropicKey ? "anthropic" : openaiKey ? "openai" : null;

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === "production",
  isTest: env.NODE_ENV === "test",
  /** A Vercel preview (Coding desk branch): test database, no live integrations. */
  isPreview,
  port: env.PORT,
  apiUrl: env.API_URL,
  appUrl: env.APP_URL.replace(/\/+$/, ""),
  logLevel: env.LOG_LEVEL,

  cache: {
    url: env.REDIS_URL,
    namespace: env.REDIS_CACHE_NAMESPACE ?? "spacematch:" + env.NODE_ENV,
  },

  cmaWorker: {
    key: env.CMA_WORKER_KEY,
  },
  /** Older CMA requests moved to the CMA Builder per cron run (cma.dispatch.ts). */
  cmaRequestDispatch: env.CMA_REQUEST_DISPATCH,

  cron: {
    secret: env.CRON_SECRET,
  },

  cmaBuilder: {
    authorizedBrowserSources: splitList(env.CMA_BROWSER_AUTHORIZED_SOURCES),
    mred: { username: env.CMA_MRED_USERNAME, password: env.CMA_MRED_PASSWORD },
    browserConcurrency: env.CMA_BROWSER_CONCURRENCY,
    browserTimeoutMs: env.CMA_BROWSER_TIMEOUT_MS,
    browserExecutable: env.CMA_BROWSER_EXECUTABLE,
    mapboxAccessToken: env.CMA_MAPBOX_ACCESS_TOKEN,
    mapTileUrl: env.CMA_MAP_TILE_URL,
    mapTileAttribution: env.CMA_MAP_TILE_ATTRIBUTION,
    exportInline: env.CMA_EXPORT_MODE === "inline",
    // Fixtures are never offered in production, whatever the variable says.
    devFixtures: env.CMA_DEV_FIXTURES && env.NODE_ENV === "test",
    rentcast: { key: env.RENTCAST_API_KEY, url: env.RENTCAST_API_URL.replace(/\/+$/, "") },
    refreshThresholdPct: env.CMA_REFRESH_THRESHOLD_PCT,
    workerPollMs: env.CMA_WORKER_POLL_MS,
    researchCacheHours: env.CMA_PROPERTY_RESEARCH_CACHE_HOURS,
    worker: { url: env.CMA_WORKER_URL?.replace(/\/+$/, ""), secret: env.CMA_WORKER_SECRET, port: env.CMA_WORKER_PORT },
  },

  reelStudio: {
    testPayments: env.REEL_TEST_PAYMENTS === undefined ? env.NODE_ENV !== "production" : env.REEL_TEST_PAYMENTS === "true",
    recipient: env.REEL_ZELLE_RECIPIENT,
    confirmers: splitList(env.REEL_PAYMENT_CONFIRMERS),
    alertEmail: env.REEL_PAYMENT_ALERT_EMAIL,
    driveAccount: env.REEL_DRIVE_SERVICE_ACCOUNT,
    driveKey: env.REEL_DRIVE_PRIVATE_KEY,
    driveFolders: env.REEL_DRIVE_FOLDERS,
    scribeKey: env.REEL_SCRIBE_KEY,
    anthropicKey,
    anthropicModel: env.REEL_ANTHROPIC_MODEL,
    plannerKey: openaiKey,
    plannerModel: env.REEL_PLANNER_MODEL,
    planner,
    editingConfigured: !!(env.REEL_SCRIBE_KEY && planner),
    fishKey: env.FISH_API_KEY,
    fishModel: env.FISH_MODEL,
    /** Service that clones "My voice". Fish is free (dubbed audio); ElevenLabs re-voices the original recording (Starter plan). */
    cloneProvider: (env.VOICE_CLONE_PROVIDER === "elevenlabs" && env.REEL_SCRIBE_KEY ? "elevenlabs"
      : env.VOICE_CLONE_PROVIDER === "fish" && env.FISH_API_KEY ? "fish"
      : env.FISH_API_KEY ? "fish" : env.REEL_SCRIBE_KEY ? "elevenlabs" : null) as "fish" | "elevenlabs" | null,
  },

  reels: {
    url: env.REELS_API_URL.replace(/\/+$/, ""),
    key: env.REELS_API_KEY,
    /** Always on: the key is optional (sent only when set). */
    isConfigured: true,
  },

  push: {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT,
    get isConfigured() {
      return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
    },
  },

  fub: {
    system: env.FUB_SYSTEM,
    systemKey: env.FUB_SYSTEM_KEY,
  },
  stripe: {
    envKey: env.STRIPE_RESTRICTED_KEY ?? env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  },

  slack: {
    /** One workspace connected by hand (optional once "Add to Slack" is used). */
    botToken: env.SLACK_BOT_TOKEN,
    signingSecret: env.SLACK_SIGNING_SECRET,
    clientId: env.SLACK_CLIENT_ID,
    clientSecret: env.SLACK_CLIENT_SECRET,
    redirectUri: env.SLACK_REDIRECT_URI,
    /** "Add to Slack" can connect workspaces. */
    canInstall: Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET),
    /** Slack works at all: signed requests, and a token (by hand or from "Add to Slack"). */
    isConfigured: Boolean(env.SLACK_SIGNING_SECRET && (env.SLACK_BOT_TOKEN || (env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET))),
  },

  forms: {
    escalationTo: env.FORM_ESCALATION_TO.split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
  },

  /** Listing ad cards: Google Analytics, Meta Ads, Google Ads (read-only; each skipped until set). */
  ads: {
    ga: {
      property: env.GA_PROPERTY_ID,
      account: env.GA_SERVICE_ACCOUNT ?? env.REEL_DRIVE_SERVICE_ACCOUNT,
      key: env.GA_SERVICE_ACCOUNT ? env.GA_PRIVATE_KEY : (env.GA_PRIVATE_KEY ?? env.REEL_DRIVE_PRIVATE_KEY),
      get isConfigured() {
        return Boolean(this.account && this.key);
      },
    },
    meta: {
      token: env.META_ADS_ACCESS_TOKEN,
      account: env.META_ADS_ACCOUNT_ID,
      get isConfigured() {
        return Boolean(env.META_ADS_ACCESS_TOKEN);
      },
    },
    google: {
      developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN,
      clientId: env.GOOGLE_ADS_CLIENT_ID,
      clientSecret: env.GOOGLE_ADS_CLIENT_SECRET,
      refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN,
      customerId: env.GOOGLE_ADS_CUSTOMER_ID,
      loginCustomerId: env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replace(/\D/g, ""),
      apiVersion: env.GOOGLE_ADS_API_VERSION,
      get isConfigured() {
        return Boolean(env.GOOGLE_ADS_DEVELOPER_TOKEN && env.GOOGLE_ADS_CLIENT_ID && env.GOOGLE_ADS_CLIENT_SECRET && env.GOOGLE_ADS_REFRESH_TOKEN);
      },
    },
  },

  dotloop: {
    clientId: env.DOTLOOP_CLIENT_ID,
    clientSecret: env.DOTLOOP_CLIENT_SECRET,
    redirectUri: env.DOTLOOP_REDIRECT_URI,
    get isConfigured() {
      return Boolean(env.DOTLOOP_CLIENT_ID && env.DOTLOOP_CLIENT_SECRET);
    },
  },
  canva: {
    clientId: env.CANVA_CLIENT_ID,
    clientSecret: env.CANVA_CLIENT_SECRET,
    redirectUri: env.CANVA_REDIRECT_URI,
    scopes: env.CANVA_SCOPES,
    authUrl: env.CANVA_AUTH_URL,
    apiUrl: env.CANVA_API_URL.replace(/\/+$/, ""),
    get isConfigured() {
      return Boolean(this.clientId && this.clientSecret);
    },
  },
  zenlist: partnerOAuth({
    clientId: env.ZENLIST_CLIENT_ID,
    clientSecret: env.ZENLIST_CLIENT_SECRET,
    authUrl: env.ZENLIST_AUTH_URL,
    tokenUrl: env.ZENLIST_TOKEN_URL,
    revokeUrl: env.ZENLIST_REVOKE_URL,
    apiUrl: env.ZENLIST_API_URL,
    profilePath: env.ZENLIST_PROFILE_PATH,
    scopes: env.ZENLIST_SCOPES,
    redirectUri: env.ZENLIST_REDIRECT_URI,
  }),
  giraffe360: partnerOAuth({
    clientId: env.GIRAFFE360_CLIENT_ID,
    clientSecret: env.GIRAFFE360_CLIENT_SECRET,
    authUrl: env.GIRAFFE360_AUTH_URL,
    tokenUrl: env.GIRAFFE360_TOKEN_URL,
    revokeUrl: env.GIRAFFE360_REVOKE_URL,
    apiUrl: env.GIRAFFE360_API_URL,
    profilePath: env.GIRAFFE360_PROFILE_PATH,
    scopes: env.GIRAFFE360_SCOPES,
    redirectUri: env.GIRAFFE360_REDIRECT_URI,
  }),
  github: {
    clientId: env.GITHUB_OAUTH_CLIENT_ID,
    clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET,
    redirectUri: env.GITHUB_OAUTH_REDIRECT_URI,
    apiUrl: env.GITHUB_API_URL.replace(/\/+$/, ""),
    get isConfigured() {
      return Boolean(this.clientId && this.clientSecret);
    },
  },
  lofty: {
    key: env.LOFTY_API_KEY,
    url: env.LOFTY_API_URL.replace(/\/+$/, ""),
    get isConfigured() {
      return Boolean(env.LOFTY_API_KEY);
    },
  },
  mlsGrid: {
    token: env.MLS_GRID_TOKEN,
    url: env.MLS_GRID_URL.replace(/\/+$/, ""),
    system: env.MLS_GRID_SYSTEM,
    get isConfigured() {
      return Boolean(env.MLS_GRID_TOKEN);
    },
  },

  growth: {
    emails: env.GROWTH_EMAILS === "on",
    reportTo: env.GROWTH_REPORT_TO.toLowerCase(),
    planEmails: env.GROWTH_PLAN_EMAILS === "on",
  },

  followUps: {
    push: env.FOLLOWUP_REMINDERS !== "off",
    email: env.FOLLOWUP_REMINDERS === "on",
    summaryTo: env.FOLLOWUP_SUMMARY_TO.split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
  },

  newLeads: {
    alerts: env.NEW_LEADS_ALERTS === "on",
    alertEmails: env.NEW_LEADS_ALERT_EMAILS.split(",").map(e => e.trim().toLowerCase()).filter(Boolean),
    autoCma: env.NEW_LEADS_AUTO_CMA === "on",
    cmaAgent: env.NEW_LEADS_CMA_AGENT.toLowerCase(),
  },

  youtube: {
    key: env.YOUTUBE_API_KEY,
    uploadsPlaylist: env.YOUTUBE_UPLOADS_PLAYLIST,
    get isConfigured() {
      return Boolean(env.YOUTUBE_API_KEY);
    },
  },

  cors: {
    origins: Array.from(new Set([
      ...env.CORS_ORIGINS.split(",").map(origin => origin.trim()).filter(Boolean),
      ...(env.NODE_ENV === "production" ? ["https://hub-spacematch-admin.vercel.app"] : []),
      ...(env.NODE_ENV === "development"
        ? ["http://localhost:5174", "http://127.0.0.1:5174", "http://[::1]:5174"]
        : []),
    ])),
    website: env.WEBSITE_ORIGINS.split(",").map(origin => origin.trim().replace(/\/$/, "")).filter(Boolean),
  },

  database: {
    url: env.DATABASE_URL,
    directUrl: env.DIRECT_DATABASE_URL,
    get isConfigured() {
      return Boolean(env.DATABASE_URL);
    },
  },

  /** Kohda's database tool for admins (modules/admin-db): the kohda_admin login from migration 0047. */
  adminDb: {
    url: env.ADMIN_DB_URL,
  },

  storage: {
    endpoint: env.STORAGE_S3_ENDPOINT,
    region: env.STORAGE_S3_REGION,
    accessKeyId: env.STORAGE_S3_ACCESS_KEY_ID,
    secretAccessKey: env.STORAGE_S3_SECRET_ACCESS_KEY,
    bucket: env.STORAGE_BUCKET,
    get isConfigured() {
      return Boolean(
        env.STORAGE_S3_ENDPOINT && env.STORAGE_S3_ACCESS_KEY_ID && env.STORAGE_S3_SECRET_ACCESS_KEY,
      );
    },
  },

  auth: {
    secret: env.AUTH_SECRET,
    basePath: "/api/v1/auth",
    // Sessions slide: each visit extends them, and 60 days without a visit signs the agent out
    // (today's Hub: 60 days idle, 90 days total).
    sessionIdleDays: 60,
    // Anyone with an email at these domains may sign up; everyone else needs an invitation.
    allowedEmailDomains: splitList(env.AUTH_ALLOWED_DOMAINS),
    seedAdminEmails: splitList(env.SEED_ADMIN_EMAILS),
    seedOpsEmails: splitList(env.SEED_OPS_EMAILS),
    // Developers get the admin role (same as DEV_ADMIN_EMAILS in today's Hub).
    seedDevEmails: splitList(env.SEED_DEV_EMAILS),
    // Email codes: 6 digits, valid 10 minutes, 5 tries.
    otpLength: 6,
    otpExpiresInSeconds: 600,
    otpAllowedAttempts: 5,
  },

  /** Google Drive "Agent Videos" (modules/drive). OAuth client shared with Google Mail. */
  drive: {
    clientId: env.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    pickerApiKey: env.GOOGLE_PICKER_API_KEY,
    pickerAppId: env.GOOGLE_PICKER_APP_ID,
    rootFolderName: env.DRIVE_ROOT_FOLDER_NAME,
  },

  googleMail: {
    clientId: env.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI,
  },

  /** "Talk it in" voice fill: ElevenLabs live transcription + Claude parsing (voice-fill module). */
  voiceFill: {
    elevenLabsKey: env.REEL_SCRIBE_KEY, // ELEVEN_LABS_API_KEY / ELEVENLABS_API_KEY / REEL_SCRIBE_KEY
    model: env.VOICE_FILL_MODEL, // Gemini
    fallbackModels: env.VOICE_FILL_FALLBACK_MODELS.split(",").map(m => m.trim()).filter(Boolean),
  },

  /** Jarvis, the Hub assistant (assistant module): Claude with read-only tools over our own API. */
  assistant: {
    apiKey: env.ASSISTANT_ANTHROPIC_API_KEY ?? anthropicKey,
    model: env.ASSISTANT_MODEL,
    effort: env.ASSISTANT_EFFORT,
    dailyLimit: env.ASSISTANT_DAILY_LIMIT,
    voiceId: env.ASSISTANT_VOICE_ID,
    ttsModel: env.ASSISTANT_TTS_MODEL,
    musicKey: env.ELEVEN_LABS_MUSIC_KEY,
    musicModel: env.ELEVEN_LABS_MUSIC_MODEL,
  },
  kohda: {
    url: env.KOHDA_URL?.replace(/\/+$/, ""),
    serviceKey: env.KOHDA_SERVICE_KEY,
    /** Standalone Kohda (modules/kohda-connect). */
    appUrl: (env.KOHDA_APP_URL ?? (env.NODE_ENV === "production" ? undefined : "http://localhost:5174"))?.replace(/\/+$/, ""),
    /** The same as Kohda's KOHDA_APP_CONNECT_KEY: the Hub connects from here, with nothing to approve in Kohda. */
    connectKey: env.KOHDA_CONNECT_KEY,
  },

  /** Coding desk (coding module): coding tasks for the AI, admins only. */
  coding: {
    apiKey: env.CODING_ANTHROPIC_API_KEY ?? env.ASSISTANT_ANTHROPIC_API_KEY ?? anthropicKey,
    agentId: env.CODING_AGENT_ID,
    environmentId: env.CODING_ENVIRONMENT_ID,
    githubToken: env.CODING_GITHUB_TOKEN,
    githubReadToken: env.CODING_GITHUB_READ_TOKEN,
    githubApi: env.GITHUB_API_URL.replace(/\/+$/, ""),
    vercelTeam: env.CODING_VERCEL_TEAM,
    previewSecret: env.DESK_PREVIEW_SECRET,
    previewBypass: env.CODING_PREVIEW_BYPASS,
    repos: { backend: env.CODING_BACKEND_REPO, kohda: env.CODING_KOHDA_REPO, frontend: env.CODING_FRONTEND_REPO },
    /** Render's deploy hook for Kohda: Approve calls it after merging a Kohda change (Kohda's autoDeploy is off). */
    kohdaDeployHook: env.CODING_KOHDA_DEPLOY_HOOK,
    /** The previews' test database: Reject undoes a task's database change there. */
    testDatabaseUrl: env.PREVIEW_DATABASE_URL,
  },

  /** Listing "Neighborhood & marketing plan" (listing-plans module): OpenAI. */
  listingPlans: {
    model: env.LISTING_PLAN_MODEL,
    researchModel: env.LISTING_PLAN_RESEARCH_MODEL,
  },

  /** OpenAI (integrations/openai). REEL_PLANNER_KEY, OPENAI_API_KEY or OPENAI_KEY. */
  openai: { apiKey: openaiKey, imageModels: splitList(env.OPENAI_IMAGE_MODELS), imageQuality: env.OPENAI_IMAGE_QUALITY },
  /** Kohda's image editing: providers in order, the rest as backups (modules/assistant/assistant.images.ts). */
  images: { providers: splitList(env.IMAGE_PROVIDERS).filter((p): p is "openai" | "gemini" => p === "openai" || p === "gemini") },

  /** CMA portal data (property-intelligence/portals): which portals, proxy tier, cache, photos per report. */
  cmaPortals: {
    sites: env.CMA_PORTALS.split(",").map(s => s.trim().toLowerCase()).filter(Boolean),
    proxy: env.CMA_PORTAL_PROXY,
    cacheHours: env.CMA_PORTAL_CACHE_HOURS,
    photos: env.CMA_PORTAL_PHOTOS,
    search: env.CMA_PORTAL_SEARCH === "true",
  },

  /** Lob postcards (integrations/lob). mode "live" only with a live_ secret key. */
  lob: (() => {
    const secret = env.LOB_SECRET_KEY;
    const live = !!secret?.startsWith("live_");
    return { secretKey: secret, testKey: env.LOB_TEST_SECRET_KEY ?? (secret && !live ? secret : undefined), mode: (live ? "live" : "test") as "live" | "test", ownLive: env.LOB_OWN_ACCOUNTS_LIVE === "true" };
  })(),

  /** Seller lists ("Mail the neighbors"): owner records from county open data. */
  sellerLists: { cookAppToken: env.COOK_COUNTY_APP_TOKEN },

  /** Admin › Settings › API keys (api-keys module): the AI keys in use, and the optional admin keys that read spend. */
  apiKeys: {
    anthropic: env.ASSISTANT_ANTHROPIC_API_KEY ?? anthropicKey,
    openai: openaiKey,
    gemini: env.GEMINI_API_KEY,
    elevenlabs: env.REEL_SCRIBE_KEY,
    anthropicAdmin: env.ANTHROPIC_ADMIN_KEY,
    openaiAdmin: env.OPENAI_ADMIN_KEY,
  },

  /** Google Gemini (integrations/gemini). */
  gemini: { apiKey: env.GEMINI_API_KEY, imageModels: splitList(env.GEMINI_IMAGE_MODELS) },

  /** Firecrawl page fetches (integrations/firecrawl). "Connect to Zillow" uses it when the key is set. */
  firecrawl: {
    apiKey: env.FIRECRAWL_API_KEY,
    apiUrl: env.FIRECRAWL_API_URL.replace(/\/+$/, ""),
    proxy: env.FIRECRAWL_PROXY,
  },

  /** "Connect to Zillow" (stealth Zillow read): proxy and retries (listing.zillow.ts). */
  zillowCheck: {
    proxyUrl: env.ZILLOW_PROXY_URL,
    maxAttempts: env.ZILLOW_MAX_ATTEMPTS,
  },

  /** Inbox agents forward Zillow report emails to (team@ in production; any Gmail while testing). */
  reportsMailbox: {
    host: env.REPORTS_IMAP_HOST,
    port: env.REPORTS_IMAP_PORT,
    user: env.REPORTS_IMAP_USER,
    password: env.REPORTS_IMAP_PASSWORD?.replace(/\s+/g, ""), // Google shows app passwords as "abcd efgh ijkl mnop"
    mailbox: env.REPORTS_IMAP_MAILBOX,
    get isConfigured() {
      return Boolean(env.REPORTS_IMAP_USER && env.REPORTS_IMAP_PASSWORD);
    },
  },

  mail: {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE ?? env.SMTP_SSL ?? env.SMTP_PORT === 465,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS ?? env.SMTP_PASSWORD,
    from: env.MAIL_FROM ?? env.SMTP_FROM ?? (env.SMTP_USER ? `SpaceMatch Hub <${env.SMTP_USER}>` : undefined),
    replyTo: env.MAIL_REPLY_TO,
    mode: env.MAIL_MODE,
    get isConfigured() {
      return Boolean(env.SMTP_USER && (env.SMTP_PASS ?? env.SMTP_PASSWORD));
    },
  },
} as const;

export type AppConfig = typeof config;
