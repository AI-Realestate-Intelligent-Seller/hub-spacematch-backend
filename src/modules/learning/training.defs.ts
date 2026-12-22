// Copy of frontend/convex/trainingDefs.ts (module ids, quiz answers). Keep the two in step.
// SpaceMatch Academy (2026-10-19): 7 tracks; 2026-12-05 added track 1 "First Paycheck: 30 days" (Michael, for low producers like Rada). 2026-12-06 added track 5 "Case Study: 25 Devonshire" (Michael, from his Fieldy recording). Each track = modules + a role-play drill + a 5-question certification check.
// Certified = all modules done + check passed (4/5) + a staff sign-off. Stored per user in hubSettings `training:<userId>`.
// Module ids are stored in progress; don't rename ids once agents have progress (track ids are display-only except quiz/certs).
export type TrainingModule = {
  id: string;
  title: string;
  minutes: number;
  playbook?: string;
  to?: string;
  href?: string;
  /** Private PDF in storage (training/<file>.pdf), opened only by signed-in agents/staff. */
  file?: string;
  note?: string;
};
export type QuizQ = {
  q: string;
  options: string[];
  answer: number;
  why: string;
};
export type Drill = { scenario: string; partner: string; good: string[] };
export type TrainingTrack = {
  id: string;
  n: number;
  title: string;
  blurb: string;
  icon: string;
  outcome: string;
  modules: TrainingModule[];
  drill: Drill;
  quiz: QuizQ[];
};

export const PASS_MARK = 4;

const pb = (id: string, title: string, minutes: number): TrainingModule => ({
  id: `pb:${id}`,
  playbook: id,
  title,
  minutes,
});

export const TRAINING_TRACKS: TrainingTrack[] = [
  {
    id: "paycheck",
    n: 1,
    title: "First Paycheck: 30 Days",
    icon: "Wallet",
    blurb:
      "Start here if you need a deal this month. One hour a day of conversations, aimed at a signed agreement.",
    outcome:
      "2 appointments held and 1 signed agreement (listing, buyer or lease) by day 30.",
    modules: [
      pb("first-paycheck", "Read first: your 30-day plan and daily hour", 5),
      { ...pb("speed-to-lead", "Speed-to-lead", 4), note: "Week 1" },
      { ...pb("objections", "Handling common objections", 5), note: "Week 1" },
      {
        id: "x:pc-muse",
        to: "/muse",
        title: "Practice the appointment call with your Muse coach",
        minutes: 15,
        note: "Week 1 · every day",
      },
      {
        id: "x:pc-inbox",
        to: "/inbox",
        title: "Work every lead in your inbox and log it in Lofty",
        minutes: 30,
        note: "Week 1 · every day",
      },
      { ...pb("home-value-calls", "Home-value calls to people you know (script)", 5), note: "Week 2 · 1-min video" },
      { ...pb("cma-first", "The CMA-first seller appointment", 4), note: "Week 2" },
      {
        id: "x:pc-cma",
        to: "/new",
        title: "Request a CMA for a homeowner who said yes",
        minutes: 5,
        note: "Week 2 · 4 a month included",
      },
      { ...pb("leasing", "Leasing: landlords & tenants", 6), note: "Week 3" },
      {
        id: "x:pc-rentals",
        to: "/commission-rentals",
        title: "Pick 5 buildings that pay commission and send them to a renter",
        minutes: 15,
        note: "Week 3",
      },
      {
        id: "x:pc-open-house",
        to: "/open-houses",
        title: "Host an open house on a team listing",
        minutes: 15,
        note: "Week 3 · book it, then read the Open house playbook",
      },
      { ...pb("buyer-consultation", "Buyer consultation + buyer rep agreement", 5), note: "Week 4" },
      { ...pb("offers-illinois", "Writing & negotiating offers in Illinois", 6), note: "Week 4" },
      {
        id: "f:pay-at-closing-leads",
        file: "pay-at-closing-leads",
        title: "Pick one pay-at-closing lead source",
        minutes: 10,
        note: "Week 4 · team only · talk to Michael before you sign up",
      },
    ],
    drill: {
      scenario:
        "Call a friend who owns a condo in Logan Square and offer a free home-value update. You haven't talked in 6 months.",
      partner:
        'Play the friend: friendly but not selling. Push back twice: "We\'re not moving" and "I already looked on Zillow."',
      good: [
        "Opens warm and gets to the reason in under 30 seconds",
        "Answers both push-backs calmly, without arguing",
        "Asks about updates to the home",
        "Books the 15-minute walk-through with two time options",
        "Asks for a referral before hanging up",
      ],
    },
    quiz: [
      {
        q: "You have one hour today. What's the split?",
        options: [
          "60 minutes on social media",
          "15 practice, 30 talking to people, 15 logging and booking",
          "30 reading playbooks, 30 emails",
          "Whatever comes up",
        ],
        answer: 1,
        why: "Practice, then conversations, then log and book the next step.",
      },
      {
        q: "Who do you call first for home-value calls?",
        options: [
          "Random numbers from a list",
          "Homeowners you know, starting with your A and B sphere",
          "Renters",
          "Other agents",
        ],
        answer: 1,
        why: "People who know you say yes more often, and cold numbers need a Do Not Call check first.",
      },
      {
        q: "A homeowner says yes to a value report. Next step?",
        options: [
          "Email a Zillow link",
          "Ask about updates, request the CMA, and book a 15-minute walk-through",
          "Wait for them to call back",
          "Send a listing agreement",
        ],
        answer: 1,
        why: "The in-person walk-through is where the listing conversation happens.",
      },
      {
        q: "Why work rentals in week 3?",
        options: [
          "They pay the most",
          "They close in weeks, and renters become buyers later",
          "Michael requires it",
          "No reason",
        ],
        answer: 1,
        why: "A lease can pay this month, and today's renter is next year's buyer.",
      },
      {
        q: "Before signing up for a pay-at-closing lead program, you…",
        options: [
          "Sign up for all of them",
          "Talk to Michael first",
          "Only read the fee",
          "Ask the lead company",
        ],
        answer: 1,
        why: "Referral fees come out of team GCI and some programs conflict with team routing.",
      },
    ],
  },
  {
    id: "start",
    n: 2,
    title: "SpaceMatch OS",
    icon: "Rocket",
    blurb:
      "How our machine works, the rules, and your tools. Finish in week one.",
    outcome:
      "You know where every lead, form and question goes, and your tools are set up.",
    modules: [
      pb("spacematch-os", "SpaceMatch OS: how our machine works", 5),
      pb("team-agreement", "Team Agreement cheat sheet", 5),
      pb("lead-routing", "Lead routing & pond rules", 4),
      pb("brand-compliance", "Brand & compliance guide", 4),
      pb("fair-housing", "Fair housing, advertising & wire fraud", 5),
      {
        id: "x:lofty-setup",
        href: "https://docs.google.com/document/d/1HIwVTqCbC91l-Ow_6PQOprzpTunCbxqGksApeBZjV5M",
        title: "Set up Lofty (onboarding guide)",
        minutes: 20,
      },
      {
        id: "x:tools",
        to: "/home",
        title: "Set up your tools (Home → Set up your tools)",
        minutes: 15,
      },
      {
        id: "x:muse",
        to: "/muse",
        title: "Set up your SpaceMatch Coach in Muse (AI playbook helper)",
        minutes: 2,
      },
      {
        id: "x:culture",
        href: "https://docs.google.com/document/d/1ZLZF8M3ZxofhT2lr4TfpqGUSqZ9yG8Ia2I8ck3uK2b4",
        title: "Mission, vision, values & culture",
        minutes: 5,
      },
    ],
    drill: {
      scenario:
        'A new agent asks you: "A seller just called the office line about selling their condo and their dry cleaner. What do I do?" Walk them through it, start to finish.',
      partner:
        "Play the new agent. Ask: Whose lead is it? What's the split? Who handles the business part? Where does the paperwork go?",
      good: [
        "Office-line call = team-generated lead, 50/50",
        "Call within 1 hour, log it in Lofty",
        "Business part → Michael via Business Seller form / Lead hand-off",
        "Uses forms (not DMs) for Cris and Atom",
      ],
    },
    quiz: [
      {
        q: "A new company lead is assigned to you at 2:10 pm. By when must you call?",
        options: [
          "By end of day",
          "By 3:10 pm",
          "Within 24 hours",
          "After Anna has texted twice",
        ],
        answer: 1,
        why: "Call within 1 hour; personal contact within 24 hours.",
      },
      {
        q: "A lead calls the office line about one of the team's listings. What split applies if it closes?",
        options: [
          "Your tier split",
          "50/50 team-generated",
          "100% to you after the Real cap",
          "Whatever Michael decides later",
        ],
        answer: 1,
        why: "Office line, team@ inquiries, team ads/portals and sign calls on team listings are team-generated: 50/50.",
      },
      {
        q: "A Korean-speaking lead comes in. Who gets it?",
        options: [
          "Whoever is next in rotation",
          "Matthew",
          "Sein Shin",
          "The pond",
        ],
        answer: 2,
        why: "Korean-speaking leads go to Sein Shin; Spanish-speaking leads go to Matthew.",
      },
      {
        q: "You need flyers and a Reel for a new listing. Best way to ask?",
        options: [
          "Text Cris",
          "Marketing request form",
          "Email Michael",
          "Post in a group chat",
        ],
        answer: 1,
        why: "Forms create a record and notify the right person; Cris handles marketing requests.",
      },
      {
        q: "Which line must appear in every ad and post?",
        options: [
          "Your license number only",
          "SpaceMatch Inc. · a team of Real Broker, LLC",
          "Your previous brokerage's name",
          "Nothing if it's your personal account",
        ],
        answer: 1,
        why: "Illinois advertising rules: the sponsoring brokerage is always shown.",
      },
    ],
  },
  {
    id: "leads",
    n: 3,
    title: "Lead Engine",
    icon: "PhoneCall",
    blurb:
      "Speed, a daily routine, a sphere that refers you, and reviews that sell you.",
    outcome:
      "You run a daily lead routine and a database that sends you business every year.",
    modules: [
      pb("speed-to-lead", "Speed-to-lead", 4),
      pb("lofty-daily", "Your daily Lofty routine", 4),
      pb("sphere-system", "The sphere system", 5),
      pb("seller-prospecting", "Expireds, FSBOs & quiet leads", 5),
      pb("objections", "Handling common objections", 5),
      pb("reviews-referrals", "Reviews: the engine behind every search", 3),
      {
        id: "f:pay-at-closing-leads",
        file: "pay-at-closing-leads",
        title: "Leads you pay for at closing (no upfront cost, Dec 2026)",
        minutes: 10,
        note: "Team only · talk to Michael before you sign up",
      },
      {
        id: "x:scripts",
        to: "/templates?tab=scripts",
        title: "Read the scripts & emails library",
        minutes: 10,
      },
    ],
    drill: {
      scenario:
        "Call a 'quiet' home-value lead who filled out a form 3 weeks ago and never answered Anna.",
      partner:
        'Play the homeowner: busy, a little suspicious, "just curious what it\'s worth." Push back once: "I\'m not selling anytime soon."',
      good: [
        "Opens with a reason to talk (a real number range or a nearby sale)",
        "Asks why/when/where-next without pushing",
        "Offers the CMA walk-through with two time options",
        "Logs the call and sets the next task in Lofty",
      ],
    },
    quiz: [
      {
        q: "You can't reach a new lead. What's the Day 1 routine?",
        options: [
          "One email",
          "Call + voicemail + text",
          "Wait for Anna",
          "Text only",
        ],
        answer: 1,
        why: "Day 1, Day 3 and Day 7: call + voicemail + text (email on Day 7).",
      },
      {
        q: "How often must an active lead have something logged to stay yours?",
        options: [
          "Every 3 days",
          "Every 14 days",
          "Every 30 days",
          "Only when they reply",
        ],
        answer: 1,
        why: "Log something at least every 14 days and keep the stage current.",
      },
      {
        q: "Your sphere contacts in Lofty should be…",
        options: [
          "Added to Anna's drip",
          "Tagged A/B/C with a touch rhythm, and kept out of company drips",
          "Left untagged",
          "Handed to the pond",
        ],
        answer: 1,
        why: "Sphere leads are yours; A/B/C sets the rhythm.",
      },
      {
        q: "Best moment to ask for a review?",
        options: [
          "A month after closing",
          "At keys / when the seller gets the wire",
          "During attorney review",
          "Only if they offer",
        ],
        answer: 1,
        why: "Ask at the emotional peak, with the link, while you're together.",
      },
      {
        q: 'Seller says "Your fee is too high." The best first move:',
        options: [
          "Offer a discount",
          "Acknowledge, ask what's behind it, then talk net with numbers",
          "Say it's non-negotiable",
          "Change the subject",
        ],
        answer: 1,
        why: "Acknowledge → ask → answer with numbers → confirm. Only Michael changes fees.",
      },
    ],
  },
  {
    id: "listings",
    n: 4,
    title: "Listing System",
    icon: "Home",
    blurb:
      "Win with the CMA-first appointment, price it right, launch it like an event.",
    outcome:
      "You can take a seller lead to a signed, launched, well-reported listing.",
    modules: [
      pb("cma-first", "The CMA-first seller appointment", 4),
      pb("cma-how-to", "CMA how-to", 4),
      pb("listing-presentation", "Listing presentation guide", 5),
      {
        id: "x:presentations",
        to: "/presentations",
        title: "Download your branded listing deck & seller guide",
        minutes: 10,
      },
      pb("pricing", "Pricing & price-adjustment conversations", 4),
      pb("before-market", "Before-market launch", 4),
      pb("listing-launch", "Listing launch (the 10 steps)", 5),
      pb("open-house", "Open house", 4),
    ],
    drill: {
      scenario:
        "Listing appointment, minute 40. You've shown the comps and recommended $499,000. The seller says another agent told them $540,000.",
      partner:
        'Play the seller: proud of the kitchen, needs to move by June, likes the other agent. Ask "Why should I list lower with you?"',
      good: [
        "Lets the seller pick the closest comp",
        "Explains search bands ($499K vs $540K)",
        "Shows the Day-14 checkpoint plan",
        "Asks for the listing with the agreement ready",
      ],
    },
    quiz: [
      {
        q: "How many CMAs can each agent request per month before approval is needed?",
        options: ["2", "4", "6", "Unlimited"],
        answer: 1,
        why: "4 per agent per month while limits are on; more goes to an admin for a one-tap approval.",
      },
      {
        q: "You put up a Coming Soon sign and post on Instagram. When must it be on MLS?",
        options: [
          "Within 1 business day",
          "Within 7 days",
          "Whenever photos are ready",
          "Never if it's Coming Soon",
        ],
        answer: 0,
        why: "Clear Cooperation: public marketing → MLS within 1 business day.",
      },
      {
        q: "What's the listing admin fee, and who can waive it?",
        options: [
          "$395, the agent",
          "$595, only Michael",
          "$495, Cris",
          "$195, nobody",
        ],
        answer: 1,
        why: "Listing $595 (or $495 with a co-op broker). Only Michael can waive a fee.",
      },
      {
        q: "Day 14 with fewer than ~8 showings. What now?",
        options: [
          "Wait for spring",
          "Talk price or presentation with the seller",
          "Drop the price without asking",
          "Pull the listing",
        ],
        answer: 1,
        why: "Day 14 is the price and strategy checkpoint; changes need the seller's written OK.",
      },
      {
        q: "Why price at $499,000 instead of $505,000?",
        options: [
          "Lower commission",
          "Search bands: $505K misses buyers searching up to $500K",
          "MLS rules",
          "Appraisers require it",
        ],
        answer: 1,
        why: "Think in $25K/$50K search bands.",
      },
    ],
  },
  // >>> devonshire-case-study (generated by data/agent_training/devonshire_case_study/gen_ts.py)
  {
    id: "devonshire",
    n: 5,
    title: "Case Study: How We Won 25 Devonshire",
    icon: "Trophy",
    blurb:
      "A real $1.7M listing win, step by step: the CMA seller page we printed, the questions we asked and the Hub tools we showed.",
    outcome:
      "You can run the Devonshire appointment yourself: printed seller page, goal-first questions, the new-construction price test, the system page by page, and a next step.",
    modules: [
      pb("dev-story", "Read first: the 25 Devonshire story", 6),
      { id: "x:dev-page", href: "https://hub.spacematchinc.com/plan/25-devonshire-dr-oak-brook", title: "Open the real Devonshire seller page we printed", minutes: 5 },
      pb("dev-prep", "1. Before you go: CMA, seller page, printout", 5),
      pb("dev-walkthrough", "2. Walk the house first", 4),
      pb("dev-goal", "3. Ask about their life first", 4),
      pb("dev-price", "4. From $2M hoped to $1.7M real: the new-construction test", 6),
      pb("dev-show", "5. Show the system, page by page", 6),
      { id: "x:dev-demo", to: "/demo/seller", title: "Open the seller dashboard demo on your phone", minutes: 3 },
      pb("dev-close", "6. The video walk, the ask and the follow-up", 4),
      { id: "f:devonshire-case-study", file: "devonshire-case-study", title: "Print the whole case study (big-type PDF)", minutes: 2, note: "Team only" },
      { id: "x:dev-muse", to: "/muse", title: "Role-play the table talk with your Muse coach", minutes: 15 },
      { id: "x:dev-cma", to: "/new", title: "Request a CMA with Build my seller page on for your next appointment", minutes: 5 },
    ],
    drill: {
      scenario:
        "Kitchen table, minute 10. You've walked the house. The owner hopes for $2M and shows you a bank appraisal at $1.95M. Brand-new homes nearby cost $2.0M to $2.3M, and your CMA says $1,729,000. They want to downsize and are worried about where they'll live.",
      partner:
        "Play the owner: proud of the additions, nervous about moving twice. Ask 'Why shouldn't I list at $2 million?' and 'What do you do that other agents don't?'",
      good: [
        "Asks about the owner's goal and next home before talking price",
        "Explains bank appraisal vs. buyer-agent adjusted comps without arguing",
        "Builds the new-construction ceiling on paper ($2.0M to $2.3M new, so about $1.7M for an older house)",
        "Quotes the three market numbers and points at them on the page",
        "Shows at least 4 parts of the system with the page or Hub open",
        "Leaves with a written next step and a date",
      ],
    },
    quiz: [
      {
        q: "What did we ask first at the table?",
        options: [
          "The list price they want",
          "Our commission",
          "Their goal: if they had it their way, what comes next in life",
          "When they can move out",
        ],
        answer: 2,
        why: "The goal (downsize to a ranch) shaped the plan, the next-home search and the timeline.",
      },
      {
        q: "The owner hopes for $2M and has a $1.95M bank appraisal. What moved him at Devonshire?",
        options: [
          "We agreed to list at $2M and see",
          "We showed what a brand-new house there would cost ($2.0M to $2.3M at most), so a 1990s house tops out near $1.7M",
          "We said appraisals never matter",
          "We offered to cut our commission",
        ],
        answer: 1,
        why: "A buyer with $2M can buy new. An older house has to be the clear deal next to new construction, and the adjusted comps confirm it.",
      },
      {
        q: "Within a mile of Devonshire, what happened to the homes that sat 60+ days?",
        options: [
          "Sold at full price",
          "Sold a median 5.6% under first ask, about $95K on a $1.7M home",
          "Never sold",
          "Sold above ask",
        ],
        answer: 1,
        why: "That's the cost of the wrong price, and it's printed on the page.",
      },
      {
        q: "How do you describe our ShowingTime agent targeting?",
        options: [
          "Every broker who ever showed a home here",
          "Every agent who brought a buyer to a sale near you in the past year",
          "Every Zillow shopper",
          "Every buyer in Illinois",
        ],
        answer: 1,
        why: "Say only what we can prove: MarketView ranks agents who closed buyer sales nearby.",
      },
      {
        q: "Where does the printed seller page come from?",
        options: [
          "Cris designs it by hand",
          "Request any seller CMA; the seller page comes with it on My requests",
          "Canva",
          "The MLS",
        ],
        answer: 1,
        why: "One CMA request builds the price and the seller page. Tap Download PDF on the page to print it.",
      },
    ],
  },
  // <<< devonshire-case-study
  {
    id: "buyers",
    n: 6,
    title: "Buyer System",
    icon: "FileSignature",
    blurb:
      "Agreement first, value clear, offers that win, closings that stay on time.",
    outcome:
      "You can sign a buyer, write a winning Illinois offer and close on schedule.",
    modules: [
      pb("buyer-consultation", "Buyer consultation + buyer rep agreement", 5),
      pb(
        "commission-talk",
        "Explaining your value after the NAR settlement",
        4,
      ),
      {
        id: "x:buyer-guide",
        to: "/presentations?guide=buyer",
        title: "Download your branded buyer guide",
        minutes: 3,
      },
      pb("offers-illinois", "Writing & negotiating offers in Illinois", 6),
      pb("contract-to-close", "Contract to close", 5),
    ],
    drill: {
      scenario:
        'First call with a buyer from Zillow who wants to see a condo tomorrow and asks, "Why do I have to sign something just to look?"',
      partner:
        "Play the buyer: first-time, not pre-approved, worried about fees. Ask who pays you.",
      good: [
        "Explains the written agreement before touring (required since 2024)",
        "Explains compensation clearly, offers the Showing Agreement for one tour",
        "Sends the Buyer Intake form + lender options",
        "Books a consult, not just a showing",
      ],
    },
    quiz: [
      {
        q: "When must a buyer sign a written agreement?",
        options: [
          "At offer",
          "Before the first tour",
          "At closing",
          "Only for new construction",
        ],
        answer: 1,
        why: "Required before touring since the 2024 NAR settlement.",
      },
      {
        q: "Attorney review in Illinois usually lasts…",
        options: ["24 hours", "5 business days", "30 days", "Until closing"],
        answer: 1,
        why: "Usually 5 business days after acceptance.",
      },
      {
        q: "A client gets an email with new wiring instructions. They should…",
        options: [
          "Wire right away",
          "Call the title company at a number they look up themselves",
          "Reply to the email",
          "Ask you to forward it",
        ],
        answer: 1,
        why: "We never send wiring instructions; confirm by phone only.",
      },
      {
        q: "Under contract. Who opens the file and tracks deadlines?",
        options: [
          "Atom, via a TC request",
          "The lender",
          "Michael",
          "Nobody until closing",
        ],
        answer: 0,
        why: "Submit a TC request; Atom opens the file. Upload to ReZEN and dotloop.",
      },
      {
        q: "Can buyer-agent compensation be advertised on MLS?",
        options: [
          "Yes, in remarks",
          "No, it's negotiated in the deal",
          "Only for listings over $1M",
          "Only on Coming Soon",
        ],
        answer: 1,
        why: "Post-settlement, offers of compensation are off MLS and negotiated.",
      },
    ],
  },
  {
    id: "edge",
    n: 7,
    title: "Our Edge: Business, Commercial & Leasing",
    icon: "Store",
    blurb:
      "What most residential teams can't do. Spot it, route it, earn from it.",
    outcome:
      "You spot business, commercial and rental opportunities and route them correctly.",
    modules: [
      pb("biz-radar", "Business & commercial radar", 4),
      pb(
        "business-valuation",
        "Business valuation basics: SDE, add-backs & SBA",
        6,
      ),
      pb("commercial-business", "Commercial / business-sale playbook", 6),
      {
        id: "f:biz-building-cheat-sheet",
        file: "biz-building-cheat-sheet",
        title:
          "Cheat sheet: selling a business with its building (Galena case study)",
        minutes: 15,
        note: "Team only",
      },
      {
        id: "f:advanced-business-underwriting",
        file: "advanced-business-underwriting",
        title: "Advanced business sales: financials & bank underwriting",
        minutes: 60,
        note: "Team only · Advanced case study",
      },
      {
        id: "x:commercial-howtos",
        href: "https://drive.google.com/drive/folders/1MhN15IMVI_lPdAO3Y7hvD69BqEeq4ugw",
        title: "Commercial how-tos (Crexi, Buildout)",
        minutes: 15,
      },
      pb("leasing", "Leasing: landlords & tenants", 6),
      {
        id: "x:lease-cma",
        to: "/lease",
        title: "Request your first lease CMA",
        minutes: 5,
      },
    ],
    drill: {
      scenario:
        "At a listing appointment the seller mentions they own two laundromats and want to retire in a year.",
      partner:
        "Play the seller: asks what the laundromats are worth and whether you can list them on Zillow.",
      good: [
        "Doesn't give a value on the spot",
        "Explains confidentiality (blind teaser, NDA before financials)",
        "Asks for 3 years of tax returns, lease and equipment list",
        "Routes to Michael via Business Seller form / Lead hand-off",
      ],
    },
    quiz: [
      {
        q: "What can a business-sale teaser show?",
        options: [
          "Name and address",
          "City and state only",
          "Full financials",
          "Owner's phone",
        ],
        answer: 1,
        why: "Blind teaser only; financials after a signed NDA.",
      },
      {
        q: "What do buyers' lenders underwrite a business sale on?",
        options: [
          "The seller's P&L",
          "Filed tax returns",
          "The asking price",
          "Verbal cash figures",
        ],
        answer: 1,
        why: "Tax returns, not P&Ls; unreported cash doesn't count.",
      },
      {
        q: "SDE is…",
        options: [
          "Gross sales",
          "Net profit + owner's salary + perks + interest + depreciation + true one-time expenses",
          "Rent × 12",
          "Price ÷ 3",
        ],
        answer: 1,
        why: "Seller's discretionary earnings, every add-back proven.",
      },
      {
        q: "A Chicago landlord's apartment. Which lease?",
        options: [
          "Cook County lease",
          "Chicago Residential Lease (RLTO)",
          "Evanston Model Lease",
          "Any lease",
        ],
        answer: 1,
        why: "City of Chicago → RLTO lease plus its required disclosures.",
      },
      {
        q: "Can a Chicago landlord reject an applicant for paying with a housing voucher?",
        options: [
          "Yes",
          "No, source of income is protected",
          "Only in winter",
          "If the rent is high",
        ],
        answer: 1,
        why: "Chicago and Cook County protect source of income.",
      },
    ],
  },
  {
    id: "marketing",
    n: 8,
    title: "Content, Ads & AI",
    icon: "Megaphone",
    blurb:
      "Video that builds trust, ads you can read, AI that saves hours, safely.",
    outcome:
      "You publish weekly, read ad results and use AI without compliance risk.",
    modules: [
      pb("social-video", "Instagram & video for agents", 4),
      pb(
        "video-leadgen",
        "Video-first lead gen: Reels, YouTube & AI avatars",
        5,
      ),
      pb("ai-toolkit", "AI toolkit for agents", 6),
      pb("ads-analytics", "Ads & analytics", 5),
    ],
    drill: {
      scenario:
        "Use the AI prompts to draft an MLS description and a 30-second Reel script for a real listing (or the sample in Templates). Read both out loud to a teammate.",
      partner:
        "Play compliance: spot any fair-housing language, invented facts, or a missing brokerage line.",
      good: [
        "Describes the home, not the buyer",
        "Every fact checked against MLS",
        "Hook in 3 seconds, one call to action",
        "Brokerage line included",
      ],
    },
    quiz: [
      {
        q: "Which listing phrase is a fair-housing red flag?",
        options: [
          "Fenced yard",
          "Perfect for young families",
          "Updated 2022 kitchen",
          "Two blocks to the train",
        ],
        answer: 1,
        why: "Describe the home, never the ideal buyer.",
      },
      {
        q: "What should never be pasted into a public AI tool?",
        options: [
          "Bedroom count",
          "A client's bank statement or SSN",
          "A neighborhood name",
          "Public MLS stats",
        ],
        answer: 1,
        why: "No client financials, IDs or contracts in public AI tools.",
      },
      {
        q: "Your ad has a low click rate (under ~1%). First fix?",
        options: [
          "Double the budget",
          "Change the first photo or headline",
          "Stop all ads",
          "Target the whole state",
        ],
        answer: 1,
        why: "Low clicks = the creative isn't stopping people.",
      },
      {
        q: "What do sellers see about their ads?",
        options: [
          "Budget and spend",
          "Results: reach, clicks, views",
          "Nothing",
          "Your ad account login",
        ],
        answer: 1,
        why: "Sellers see results, never spend.",
      },
      {
        q: "Best hook placement in a Reel?",
        options: [
          "The last 3 seconds",
          "The first 3 seconds",
          "In the caption only",
          "Doesn't matter",
        ],
        answer: 1,
        why: "Hook in the first 3 seconds; captions on.",
      },
    ],
  },
  {
    id: "numbers",
    n: 9,
    title: "Run It Like a Business",
    icon: "BarChart3",
    blurb:
      "Your plan in numbers, a weekly scorecard, and the 90-day growth plan.",
    outcome:
      "You know your numbers and track the inputs that produce closings.",
    modules: [
      pb("gci-plan", "Your business plan in numbers", 5),
      pb("weekly-scorecard", "The weekly scorecard", 5),
      {
        id: "x:growth",
        to: "/growth",
        title: "Start the 90-day Growth Playbook",
        minutes: 5,
        note: "Tracked item by item",
      },
    ],
    drill: {
      scenario:
        "Sit with Brandon or Michael and present your plan: income goal → GCI → closings → appointments → weekly conversations.",
      partner:
        "Play the coach: ask where the appointments will come from, and what you'll do the week numbers drop.",
      good: [
        "Uses their real split and fees",
        "Has a weekly conversation target",
        "Names lead sources (team leads + sphere + own marketing)",
        "Commits to a 9–11 lead block",
      ],
    },
    quiz: [
      {
        q: "Which is a lead measure you control this week?",
        options: [
          "Closings",
          "Conversations",
          "Market prices",
          "Interest rates",
        ],
        answer: 1,
        why: "Track inputs (conversations, appointments); closings follow.",
      },
      {
        q: "Tier 2 split before the Real cap on self-generated deals?",
        options: ["70%", "75%", "85%", "50%"],
        answer: 1,
        why: "Tier 2 Producer ($50K–$125K GCI): 75 / 85.",
      },
      {
        q: "What's the Real Broker annual cap?",
        options: ["$4,000", "$12,000", "$16,000", "No cap"],
        answer: 0,
        why: "$4,000 per cap year.",
      },
      {
        q: "Lots of conversations, few appointments. Fix…",
        options: [
          "Your listing presentation",
          "The ask (objection drills)",
          "Your closing process",
          "Nothing",
        ],
        answer: 1,
        why: "Fix the weakest funnel stage first.",
      },
      {
        q: "How much of each check should you set aside for taxes?",
        options: ["0%", "About 25–30%", "50%", "Only at year end"],
        answer: 1,
        why: "You're a 1099 contractor; reserve 25–30%.",
      },
    ],
  },
];

// Unique: a playbook can sit in two tracks (First Paycheck reuses some), one tick counts for both.
export const TRAINING_MODULE_IDS: string[] = [
  ...new Set(TRAINING_TRACKS.flatMap(t => t.modules.map(m => m.id))),
];
export const TRACK_IDS: string[] = TRAINING_TRACKS.map(t => t.id);
