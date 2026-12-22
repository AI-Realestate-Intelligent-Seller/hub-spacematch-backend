// Copy of frontend/convex/growthDefs.ts (Viktor's 2026-11-26 upgrade). Keep the two in step.
// 90-day Growth Playbook checklist (from the published playbook page, 53 items + the Muse coach step added 2026-10-27).
// 2026-11-26 upgrade (Michael "go", #team-app-design 1795364937.616059): a verb button per task, scripts inline
// (no more "see section 05/07/08"), auto-checks from Hub data, retired tasks rewritten in place.
// ⚠️ Item ids are the progress keys (growthProgress.done). Never rename or delete an id: rewrite the text instead.
// The three "Level N is complete when" rows are milestones now: still checkable, not counted as tasks.
export type AutoKey =
  | "reviews_sent"
  | "reviews_live"
  | "gbp"
  | "listing_profiles"
  | "brokerage_team"
  | "area"
  | "youtube"
  | "open_house";
export type GrowthButton = { label: string; to: string }; // "/path", "#score" (Growth Score card) or https://…
export type GrowthScript = { title: string; body: string };
export type GrowthItem = {
  id: string;
  text: string;
  milestone?: boolean;
  button?: GrowthButton;
  script?: GrowthScript;
  auto?: AutoKey;
};
export type GrowthWeek = { title: string; items: GrowthItem[] };
export type GrowthLevel = { id: string; label: string; title: string; who: string; weeks: GrowthWeek[]; doneWhen: string };

export const GROWTH_PLAYBOOK_URL = "https://spacematchinc.viktor.page/spacematch-growth-playbook";

// Every day, on top of the week's tasks (Michael 11-26: the plan was almost all social media).
export const DAILY_HABIT =
  "Answer every new lead within the hour, have 5 real conversations, and log them in Lofty. 15 minutes.";

const S = {
  bio: {
    title: "Instagram bio formula",
    body: "[Neighborhood/market] real estate · SpaceMatch Inc.\nI help [who] [do what] in [where]\n[Number] homes sold · [X] five-star reviews\n↓ Free [neighborhood] market report",
  },
  grid: {
    title: "The weekly grid",
    body: "Mon · The Number: one stat from your patch, 40-second video.\nTue · Walk the block: 20 seconds of the neighborhood, one honest opinion.\nWed · Teach one thing: 5-slide carousel, last slide is the ask.\nThu · The deal: a property or business with the actual math on it.\nFri · You: your story, the team, a closing, a client win.\nDaily · 3 story frames + 10 real DMs.",
  },
  batch: {
    title: "The 90-minute Sunday batch",
    body: "0:00–0:15  Open the Market update kit for this week's number. Write five captions in one sitting.\n0:15–0:60  Go outside. Film all five videos back to back in one outfit.\n0:60–0:80  Edit: trim, captions, the gold-and-black template on the carousel.\n0:80–0:90  Schedule all five and set your daily story reminder.",
  },
  fiveMin: {
    title: "Five-minute first response",
    body: "Hi [name], Michael's teammate [your name] with SpaceMatch. Got your note about [address/topic].\n\nShort answer: [one useful sentence, right now]\n\nI'll pull the full details and send them within the hour. Easier by text or a quick call? I'm free [time] or [time] today.",
  },
  commentDm: {
    title: "Comment-to-DM play",
    body: "CAPTION ENDING:\nWant the full [neighborhood] report with every sale from the last 90 days? Comment REPORT and I'll send it over.\n\nWHEN THEY COMMENT, reply publicly:\nSent! 📩\n\nTHEN DM:\nHey [name], here's that [neighborhood] report. [attach]\nQuick question so I send you the right stuff next month: are you looking in [neighborhood] yourself, or just keeping an eye on your own place?",
  },
  softAsk: {
    title: "The soft ask",
    body: "No pressure at all. Is this a this-year thing or a someday thing? Either is fine, I just want to send you the right stuff.",
  },
  video: {
    title: "The 40-second video skeleton",
    body: "0:00–0:03  HOOK: the number or the claim. No greeting. \"A 2-flat in Avondale just sold for $610,000.\"\n0:03–0:12  CONTEXT: why that's surprising or useful.\n0:12–0:30  SUBSTANCE: the actual insight. Show your work.\n0:30–0:40  ASK: one specific action. \"If you own a two-flat around here, DM me 'VALUE' and I'll run yours.\"",
  },
  bridge: {
    title: "Investor bridge message",
    body: "Hey [name], hope [address] is treating you well. Ran the numbers on your place this week out of curiosity: you're sitting on roughly [$X] in equity. Most people never do anything with that. A few turn it into a second property that pays for itself.\n\nWant me to put together a one-pager showing what a small multi in [area] would actually cash flow for you? No cost, no pitch, just the math.",
  },
  scorecard: {
    title: "The monthly scorecard (Level 1 / 2 / 3)",
    body: "Posts per week: 5 / 5 / 5–7\nOf those, videos: 3 / 4 / 5\nIntentional DMs per day: 5 / 10 / 10\nNew reviews per month: 2 / 3 / 4+\nMedian lead response time: under 5 min\nLive profiles, consistent: 8 / 8 / 11\nConversations → appointments per month: 2 / 5 / 10\nListing appointments per month: 1 / 3 / 6\nInvestment / commercial conversations per month: 0 / 2 / 8",
  },
} satisfies Record<string, GrowthScript>;

const PROFILES_BTN: GrowthButton = { label: "Add your profile links", to: "#score" };

export const GROWTH_LEVELS: GrowthLevel[] = [
  {
    id: "l1",
    label: "Level 1 · Days 1–30",
    title: "Foundation",
    who: "Brand new, or invisible online. Under 500 followers. Fewer than 5 reviews.",
    weeks: [
      {
        title: "Week 1 · Become findable",
        items: [
          { id: "l1-1", text: "Get one professional headshot. Plain background, natural light, shoulders up, no sunglasses. **Use the identical file on every platform.**" },
          { id: "l1-2", text: "Claim and complete your **Google Business Profile**. Category: Real Estate Agent. Add photos, hours, service area.", button: { label: "Connect your Google profile", to: "#score" }, auto: "gbp" },
          { id: "l1-3", text: "Claim and complete **Zillow, Realtor.com, and Homes.com** profiles. Fill every optional field: languages, price range, areas served.", button: PROFILES_BTN, auto: "listing_profiles" },
          { id: "l1-4", text: "Update your **Real Broker profile** and your SpaceMatch team page bio to match.", button: PROFILES_BTN, auto: "brokerage_team" },
          { id: "l1-5", text: "Write your one sentence: **\"I help ___ in ___ do ___.\"** Paste it into every profile, word for word. Your Growth Score card lists the 8 profiles to have live.", button: PROFILES_BTN },
          { id: "l1-muse", text: "Set up your **SpaceMatch Coach in Muse** (2 minutes). Then ask it every morning: \"What are my 3 tasks today?\"", button: { label: "Set up Muse coach", to: "/muse" } },
          { id: "l1-6", text: "Switch Instagram to a **Business account**. Write your bio with the formula below. Add a phone-tap contact button.", script: S.bio, button: { label: "Add your Instagram", to: "#score" } },
        ],
      },
      {
        title: "Week 2 · Bank the proof you already have",
        items: [
          { id: "l1-7", text: "List every past client, friend, and family member who has bought or sold. **Send each one a review request.**", button: { label: "Send review requests", to: "/reviews" }, auto: "reviews_sent" },
          { id: "l1-8", text: "Get your first **five reviews live** on Google and Zillow. Zero closings? Ask former colleagues or clients from your previous career for a LinkedIn recommendation instead.", button: { label: "Open Google reviews", to: "/reviews" }, auto: "reviews_live" },
          { id: "l1-9", text: "Screenshot each review and post it. One review = one post. That's five posts from work you already did.", button: { label: "Get post ideas", to: "/post-ideas" } },
          { id: "l1-10", text: "Post your **introduction video**: 30 seconds, who you were before real estate, why you do this now. Pin it to your profile.", button: { label: "Make a Reel", to: "/reels" } },
        ],
      },
      {
        title: "Week 3 · Pick your patch and learn it",
        items: [
          { id: "l1-11", text: "Choose **one neighborhood** you can walk in an hour. Pick it as your area in the Market update kit. You are keeping it for 12 months.", button: { label: "Pick your area", to: "/market-update" }, auto: "area" },
          { id: "l1-12", text: "Learn your patch's numbers: median price, days on market, sales, year over year. **The Market update kit refreshes them from MRED every month**, so there's no spreadsheet to keep.", button: { label: "Open Market update", to: "/market-update" } },
          { id: "l1-13", text: "Walk it and film **ten 20-second clips**: coffee shop, park, train stop, the block everyone wants, the block nobody knows about. That's two weeks of content in one afternoon.", button: { label: "Upload your clips", to: "/my-videos" } },
          { id: "l1-14", text: "Preview **ten active listings** in your patch. You now have opinions, which is what makes content worth watching." },
        ],
      },
      {
        title: "Week 4 · Start the cadence and don't stop",
        items: [
          { id: "l1-15", text: "Post **five times** this week using the weekly grid below. Three must be video.", script: S.grid, button: { label: "Get post ideas", to: "/post-ideas" } },
          { id: "l1-16", text: "Put a recurring **90-minute Sunday batch block** on your calendar. Repeating. Forever.", script: S.batch },
          { id: "l1-17", text: "Turn on DM, comment and Lofty lead notifications. Answer every one **within five minutes**.", script: S.fiveMin },
          { id: "l1-18", text: "Follow and engage with **20 local businesses** in your patch. Real comments, not emojis. They are your first referral network." },
          { id: "l1-19", milestone: true, text: "Level 1 is complete" },
        ],
      },
    ],
    doneWhen: "8 profiles live and consistent, 5+ reviews, 20 posts published, and you can say your sentence without thinking.",
  },
  {
    id: "l2",
    label: "Level 2 · Days 31–60",
    title: "Engine",
    who: "You post, but nothing happens. Followers but no DMs, no leads, no closings from it.",
    weeks: [
      {
        title: "Week 5 · Diagnose why nothing is converting",
        items: [
          { id: "l2-1", text: "Open your last 30 posts. **Sort by reach.** Write down what the top 3 have in common and what the bottom 3 have in common. Make more of the top." },
          { id: "l2-2", text: "Count how many of your posts **ask for anything**. If it's under half, that's your problem: you're broadcasting, not converting." },
          { id: "l2-3", text: "Audit your first 3 seconds. If your video opens with \"Hi guys, it's me\", **that's why nobody watches**. Open on the hook or the visual.", script: S.video },
          { id: "l2-4", text: "Rewrite your bio so it names **who you help and what they get**, not your title and your brokerage.", script: S.bio },
        ],
      },
      {
        title: "Week 6 · Build the machine that catches people",
        items: [
          { id: "l2-5", text: "Create **one lead magnet**: a neighborhood market report, a first-time buyer checklist, or a \"what your building actually rents for\" analysis. One page. Branded.", button: { label: "Make a market report", to: "/market-update" } },
          { id: "l2-6", text: "Run the **comment-to-DM play** on every educational post. \"Comment REPORT and I'll send it.\"", script: S.commentDm },
          { id: "l2-7", text: "Put every lead on a **follow-up plan in Lofty** (Day 0, 1, 3, 7, 14, 30). The team's plans are already written: tag the lead and Lofty sends them. The Emails page has every message to send by hand.", button: { label: "Open Emails", to: "/emails" } },
          { id: "l2-8", text: "Add a **monthly market email** for your patch. Same numbers the Market update kit gives you. Five minutes. Compounds for years.", button: { label: "Open Market update", to: "/market-update" } },
        ],
      },
      {
        title: "Week 7 · Get on camera properly",
        items: [
          { id: "l2-9", text: "Ship **four listing or neighborhood videos** this week. Vertical, captions burned in, under 45 seconds.", button: { label: "Make a Reel", to: "/reels" } },
          { id: "l2-10", text: "Add **captions to everything**. Most people watch on mute. No captions, no views.", button: { label: "Make a Reel", to: "/reels" } },
          { id: "l2-11", text: "Do **one on-camera market update** per week: one number, what it means, what you'd do about it. 40 seconds.", script: S.video, button: { label: "Get this month's script", to: "/market-update" } },
          { id: "l2-12", text: "Start a **YouTube channel** and post the same vertical videos as Shorts. Real estate is one of the most-searched categories there and almost no local agent shows up.", button: { label: "Add your YouTube", to: "#score" }, auto: "youtube" },
        ],
      },
      {
        title: "Week 8 · Turn attention into appointments",
        items: [
          { id: "l2-13", text: "**Ten intentional DMs a day.** Not pitches: real replies to stories, congratulations, local questions. 200 conversations a month." },
          { id: "l2-14", text: "Reply to **every comment within the hour**, with a question. This is free reach." },
          { id: "l2-15", text: "Ask for the appointment in a DM at least **five times this week** with the soft ask below.", script: S.softAsk },
          { id: "l2-16", text: "Host **one open house** and film it: before, during, and the debrief. That's three posts from one Saturday.", button: { label: "Book an open house", to: "/open-houses" }, auto: "open_house" },
          { id: "l2-17", milestone: true, text: "Level 2 is complete" },
        ],
      },
    ],
    doneWhen: "You post 5×/week without thinking about it, every lead gets a reply inside 5 minutes, and you've had at least 5 conversations that turned into a showing or a listing appointment.",
  },
  {
    id: "l3",
    label: "Level 3 · Days 61–90+",
    title: "Authority",
    who: "Leads come in, but you're one of many. Ready to own a niche and add commercial.",
    weeks: [
      {
        title: "Week 9 · Claim authority, not just presence",
        items: [
          { id: "l3-1", text: "Narrow your claim to something **defensible**: \"the 2–4 unit guy in Avondale,\" \"the Hinsdale downsizing specialist,\" \"restaurant leases on the Northwest Side.\"", button: { label: "Save your niche", to: "#score" } },
          { id: "l3-2", text: "Publish a **quarterly market report** for your patch as a real branded PDF. This is the single highest-status asset a local agent can own.", button: { label: "Open Market update", to: "/market-update" } },
          { id: "l3-3", text: "Start a **recurring series** with a name: \"Cap Rate Fridays,\" \"Two-Flat Tuesdays,\" \"$400K in Portage Park.\" Named series get followed; random posts get scrolled.", button: { label: "Get post ideas", to: "/post-ideas" } },
          { id: "l3-4", text: "Get on **two local podcasts, panels, or newsletters** this quarter. Borrowed audiences are the fastest growth there is." },
        ],
      },
      {
        title: "Week 10 · Open the commercial door",
        items: [
          { id: "l3-5", text: "Learn four numbers cold: **cap rate, NOI, cash-on-cash, DSCR.** NOI = income after expenses, before debt. Cap rate = NOI ÷ price. Cash-on-cash = yearly cash flow ÷ cash invested. DSCR = NOI ÷ yearly loan payments.", button: { label: "Open the Academy", to: "/training" } },
          { id: "l3-6", text: "Create profiles on **LoopNet and Crexi**. Almost no residential agent does this. That is the whole point." },
          { id: "l3-7", text: "Publish **one investment-education post per week**: teardown of a real 2-flat, what a corner retail strip actually nets, why a $1.8M building at 8% cap is different from a $1.8M house.", button: { label: "Get post ideas", to: "/post-ideas" } },
          { id: "l3-8", text: "Run the **bridge play** on your past clients: \"You've owned this three years and you're up. Want to see what a small multi would do for you?\"", script: S.bridge, button: { label: "Open past clients", to: "/past-clients" } },
        ],
      },
      {
        title: "Week 11 · Add business brokerage",
        items: [
          { id: "l3-9", text: "Learn **SDE and add-backs**: how a small business is actually priced, and why a laundromat trades on a multiple of owner earnings rather than a price per square foot.", button: { label: "Open the Academy", to: "/training" } },
          { id: "l3-10", text: "Get familiar with **BizBuySell** and how SpaceMatch lists on it. Study two of the team's live listings end to end." },
          { id: "l3-11", text: "Talk to **five business owners in your patch** about their lease, their landlord, and their exit plan. Every one of them owns or wants real estate." },
          { id: "l3-12", text: "Post one **\"what this business actually makes\"** teardown. Nobody in your feed is making this content and it travels.", button: { label: "Get post ideas", to: "/post-ideas" } },
        ],
      },
      {
        title: "Week 12 · Build leverage",
        items: [
          { id: "l3-13", text: "Document your **own repeatable process**: batch day, posting grid, follow-up plan. Then it can be handed to an assistant or an editor." },
          { id: "l3-14", text: "Get **editing help** the moment content is eating more than five hours a week. Your time belongs in front of the camera and in appointments.", button: { label: "Order Reel editing", to: "/reels" } },
          { id: "l3-15", text: "Build **one referral relationship per month**: lender, attorney, contractor, insurance, CPA, property manager. Feature them in content; they return the favor.", button: { label: "Open Vendors", to: "/resources" } },
          { id: "l3-16", text: "On the first Monday of each month, check your numbers against the scorecard below and your Growth Score. **Adjust one thing, not five.**", script: S.scorecard, button: { label: "See your Growth Score", to: "#score" } },
          { id: "l3-17", milestone: true, text: "Level 3 is complete" },
        ],
      },
    ],
    doneWhen: "A stranger can describe what you specialize in, you have closed at least one investment or commercial transaction, and inbound leads exceed the ones you chase.",
  },
];

const ALL_ITEMS = GROWTH_LEVELS.flatMap(l => l.weeks.flatMap(w => w.items));
// Every id that can be stored (tasks + milestones): toggle accepts any of these.
export const GROWTH_ITEM_IDS: string[] = ALL_ITEMS.map(i => i.id);
// What "N of M done" counts: the real tasks.
export const GROWTH_TASK_IDS: string[] = ALL_ITEMS.filter(i => !i.milestone).map(i => i.id);
export const GROWTH_WEEKS = GROWTH_LEVELS.flatMap((l, li) => l.weeks.map(w => ({ ...w, level: li + 1, levelTitle: l.title })));
