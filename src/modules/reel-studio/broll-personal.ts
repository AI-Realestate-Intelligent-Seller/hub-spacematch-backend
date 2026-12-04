// Personal B-roll, made for every agent from their Hub profile: an animated name lower third (green screen) and an
// end card (headshot, name, office phone, logo). Built on the reel worker (Chromium + ffmpeg) and kept in storage
// under a hash of the profile, so a new name, title or headshot makes fresh ones the next time the library opens.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import { objectSize, putObject, readReportObject } from "../../integrations/storage/storage.client.js";
import { users } from "../users/user.model.js";
import { FPS, renderGraphic } from "./reel-effects.js";

export const REEL_BROLL_PERSONAL = "reelStudio.brollPersonal";
export const PERSONAL_KINDS = ["namebar", "endcard"] as const;
export type PersonalKind = (typeof PERSONAL_KINDS)[number];
export const personalCid = (kind: PersonalKind) => `me-${kind}`;
export const personalKindOf = (cid: string): PersonalKind | null => PERSONAL_KINDS.find(k => personalCid(k) === cid) ?? null;

const VERSION = 2; // bump to remake everyone's clips after a design change
const SECONDS = 5;
const OFFICE = "(773) 985-7153";
const palette = { bg: "#0A0A0A", accent: "#C9A15A", text: "#FFFFFF" };

export type PersonalProfile = { email: string; name: string; title: string | null; photoKey: string | null };

export async function personalProfile(email: string): Promise<PersonalProfile | null> {
  const [u] = await getOrm().select({ email: users.email, name: users.name, title: users.title, photoKey: users.photoKey }).from(users).where(eq(users.email, email.toLowerCase()));
  return u ?? null;
}

const folder = (p: PersonalProfile) =>
  `reels/broll/agents/${createHash("sha256").update(JSON.stringify([VERSION, p.email, p.name, p.title, p.photoKey])).digest("hex").slice(0, 20)}`;
export const personalKey = (p: PersonalProfile, kind: PersonalKind) => `${folder(p)}/${kind}.mp4`;
export const personalPosterKey = (p: PersonalProfile, kind: PersonalKind) => `${folder(p)}/${kind}.jpg`;
/** Job dedupe key: one open job per agent and profile version. */
export const personalJobKey = (p: PersonalProfile) => `${p.email}|${folder(p)}`;

export const personalMeta = (p: PersonalProfile, kind: PersonalKind) => kind === "namebar"
  ? { title: "Your name bar", desc: `"${p.name}" slides in at the bottom, 5 sec, on green. In Reel Studio the green is removed for you; in CapCut use Overlay → Remove BG → Chroma key.`, use: "First 5 seconds of any talking-head Reel.", green: true, file: `${p.name} - name bar (green screen).mp4` }
  : { title: "Your end card", desc: `Your headshot, name, ${OFFICE}, spacematchinc.com and the logo, 5 sec.`, use: "Last 3-5 seconds of every Reel.", green: false, file: `${p.name} - end card.mp4` };

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join("");

function nameBarHtml(p: PersonalProfile) {
  const role = esc(p.title?.trim() || "SpaceMatch · Real Broker");
  return `<style>
.nb{position:absolute;left:60px;right:60px;bottom:360px;display:flex;align-items:stretch;font-family:'Montserrat';
  animation:nbIn .7s cubic-bezier(.2,.85,.25,1) .2s both, nbOut .45s ease-in ${SECONDS - 0.6}s forwards}
.nb .acc{width:16px;background:var(--accent);border-radius:8px 0 0 8px;transform-origin:bottom;animation:grow .5s ease-out .2s both}
.nb .box{background:var(--bg);padding:28px 44px 30px 34px;border-radius:0 22px 22px 0;box-shadow:0 18px 40px rgba(0,0,0,.45);overflow:hidden}
.nb .name{font-size:62px;font-weight:800;line-height:1.05;color:var(--text);animation:txt .5s ease-out .45s both}
.nb .role{font-size:36px;font-weight:700;color:var(--accent);margin-top:8px;animation:txt .5s ease-out .6s both}
@keyframes nbIn{from{opacity:0;transform:translateX(-140px)}to{opacity:1;transform:none}}
@keyframes nbOut{to{opacity:0;transform:translateX(-80px)}}
@keyframes grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes txt{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
</style><div class="nb"><div class="acc"></div><div class="box"><div class="name">${esc(p.name)}</div><div class="role">${role}</div></div></div>`;
}

function endCardHtml(p: PersonalProfile, photo: string | null, logo: string) {
  const face = photo
    ? `<img class="face" src="${photo}" alt="">`
    : `<div class="face initials">${esc(initials(p.name))}</div>`;
  return `<style>
.ec{position:absolute;inset:0;background:radial-gradient(circle at 50% 36%,#2a2112 0%,#0A0A0A 62%);display:flex;flex-direction:column;align-items:center;font-family:'Montserrat';color:#fff}
.ring{margin-top:330px;width:470px;height:470px;border-radius:50%;padding:12px;background:conic-gradient(var(--accent),#f3dfb4,var(--accent));animation:pop .7s cubic-bezier(.2,1.4,.4,1) .1s both}
.face{width:100%;height:100%;border-radius:50%;object-fit:cover;background:#1c1c1c;display:flex;align-items:center;justify-content:center;font-size:170px;font-weight:800;color:var(--accent)}
.n{margin-top:64px;font-family:'Playfair Display';font-size:92px;font-weight:800;text-align:center;padding:0 60px;line-height:1.05;animation:up .6s ease-out .5s both}
.r{margin-top:18px;font-size:40px;font-weight:700;color:var(--accent);animation:up .6s ease-out .65s both}
.ph{margin-top:64px;padding:22px 54px;border-radius:999px;background:var(--accent);color:#0A0A0A;font-size:58px;font-weight:800;animation:up .6s ease-out .85s both}
.w{margin-top:30px;font-size:42px;font-weight:600;opacity:.9;animation:up .6s ease-out 1s both}
.logo{position:absolute;bottom:250px;width:300px;animation:up .6s ease-out 1.2s both}
.legal{position:absolute;bottom:170px;font-size:28px;opacity:.6;animation:up .6s ease-out 1.3s both}
@keyframes pop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}
@keyframes up{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
</style><div class="ec"><div class="ring">${face}</div><div class="n">${esc(p.name)}</div>
<div class="r">${esc(p.title?.trim() || "SpaceMatch Real Estate")}</div><div class="ph">${OFFICE}</div><div class="w">spacematchinc.com</div>
<img class="logo" src="${logo}" alt=""><div class="legal">SpaceMatch Inc. · a team of Real Broker, LLC</div></div>`;
}

const run = promisify(execFile);
const ff = (args: string[]) => run("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args], { maxBuffer: 1 << 24 });

/** Worker job: make whichever of this agent's personal clips are missing for their current profile. */
export async function personalBrollJob(payload: Record<string, unknown>, signal = new AbortController().signal) {
  const { email } = z.object({ email: z.email() }).parse(payload);
  const p = await personalProfile(email);
  if (!p) return;
  const dir = await mkdtemp(join(tmpdir(), "broll-me-"));
  try {
    for (const kind of PERSONAL_KINDS) {
      if (await objectSize(personalKey(p, kind))) continue;
      let html: string;
      if (kind === "namebar") html = nameBarHtml(p);
      else {
        const photo = p.photoKey ? await readReportObject(p.photoKey).catch(() => null) : null;
        const logo = await readFile(new URL("../../../reel-assets/logo-white.png", import.meta.url));
        html = endCardHtml(p, photo ? `data:image/jpeg;base64,${photo.toString("base64")}` : null, `data:image/png;base64,${logo.toString("base64")}`);
      }
      const frames = join(dir, kind);
      await renderGraphic(html, SECONDS, frames, signal, palette);
      const out = join(dir, `${kind}.mp4`);
      const background = kind === "namebar" ? "0x00B140" : "0x0A0A0A";
      await ff(["-f", "lavfi", "-i", `color=c=${background}:s=1080x1920:r=${FPS}:d=${SECONDS}`, "-framerate", String(FPS), "-i", join(frames, "f%05d.png"),
        "-filter_complex", "[0:v][1:v]overlay=0:0:eof_action=repeat,format=yuv420p[v]", "-map", "[v]", "-t", String(SECONDS),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-movflags", "+faststart", out]);
      const poster = join(dir, `${kind}.jpg`);
      await ff(["-ss", kind === "namebar" ? "2" : "3.5", "-i", out, "-frames:v", "1", "-vf", "scale=360:640", "-q:v", "4", poster]);
      await putObject(personalKey(p, kind), await readFile(out), "video/mp4", signal);
      await putObject(personalPosterKey(p, kind), await readFile(poster), "image/jpeg", signal);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
