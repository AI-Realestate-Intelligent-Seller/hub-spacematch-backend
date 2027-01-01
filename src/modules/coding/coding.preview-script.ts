// Runs on the AI's machine (Python; coding.agent.ts puts it there with each task): starts the Hub there on a throwaway
// database, signs in and keeps each asked page as a still picture. submit.py hands the result over, and
// coding.drawn.ts shows it on a link that needs no sign-in. Same idea as Kohda's coding/on_machine/preview.py.
// Python with its own backslashes, so String.raw: never a backtick or a dollar sign followed by a brace in here.
export const PREVIEW_SCRIPT = String.raw`#!/usr/bin/env python3
"""Draws the finished work for the person who will approve it: each page as a still picture made of its own HTML,
styles and images, without the site's scripts. The Hub shows it on a link that needs no sign-in, for an hour.

  python3 /mnt/session/uploads/preview.py /listings /admin-panel/users     pages of the Hub, signed in as an admin
  python3 /mnt/session/uploads/preview.py "/listings >> Add listing"       the page after pressing that button, tab or link
  python3 /mnt/session/uploads/preview.py --data /tmp/sample.sql /listings with made-up rows, so the page isn't empty
  python3 /mnt/session/uploads/preview.py --as agent /today                as an agent, ops or a broker
  python3 /mnt/session/uploads/preview.py http://localhost:3000 / /about   another website that runs on this machine

For the Hub it starts everything itself from the code in /workspace: an empty database that is thrown away afterwards,
the API and the website. Nothing real is on this machine. Runs on the AI's machine, which has Playwright and Chromium.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import pathlib
import platform
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlencode, urljoin, urlsplit

OUT = pathlib.Path("/tmp/hub-preview.json")
MAX_PAGES = 25
MAX_BYTES = 12_000_000  # images, fonts and styles of all pages together
MAX_HTML = 3_000_000  # one page
SECONDS = 240  # the whole run
WIDTH, HEIGHT = 1280, 800
TYPES = {"text/css": "css", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
         "image/svg+xml": "svg", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico", "font/woff2": "woff2", "font/woff": "woff",
         "font/ttf": "ttf", "font/otf": "otf"}
BY_NAME = {v: k for k, v in reversed(TYPES.items())} | {"jpeg": "image/jpeg"}
WORKSPACE = pathlib.Path(os.environ.get("PREVIEW_WORKSPACE", "/workspace"))
PERSON = "preview.admin@example.com"
ROLES = ("admin", "ops", "agent", "broker")
CSS_URL = re.compile(r"""url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3""")

DRAW = r"""() => {
  const assets = [], here = location.origin;
  const asset = (u, base) => {
    try {
      const x = new URL(u, base || document.baseURI);
      if (x.origin !== here) return x.protocol.startsWith("http") ? x.href : u;
      x.hash = "";
      let i = assets.indexOf(x.href);
      if (i < 0) i = assets.push(x.href) - 1;
      return "hub-asset:" + i + ":";
    } catch { return u; }
  };
  const css = (text, base) => text.replace(/url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)/g, (_, q, u) => 'url("' + asset(u.trim(), base) + '")');
  const root = document.documentElement, copy = root.cloneNode(true);
  const was = root.querySelectorAll("*"), now = copy.querySelectorAll("*");
  const gone = [];
  now.forEach((el, i) => {
    const from = was[i], tag = el.tagName.toLowerCase();
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || a.name === "nonce" || a.name === "srcdoc") el.removeAttribute(a.name);
    if (el.hasAttribute("style")) el.setAttribute("style", css(el.getAttribute("style")));
    if (["script", "noscript", "template", "object", "embed", "base"].includes(tag)) return gone.push(el);
    if (tag === "meta" && el.hasAttribute("http-equiv")) return gone.push(el);
    if (tag === "link") {
      if (!/\bstylesheet\b/i.test(el.rel) || from.disabled) return gone.push(el);
      el.removeAttribute("integrity"); el.removeAttribute("crossorigin");
      el.setAttribute("href", asset(from.href));
    } else if (tag === "style") {
      let text = from.textContent;
      try { if (from.sheet && !text.trim()) text = [...from.sheet.cssRules].map((r) => r.cssText).join("\n"); } catch {}
      el.textContent = css(text);
    } else if (tag === "img") {
      let src = from.currentSrc || from.src;
      if (!from.naturalWidth) try {  // an image service that needs the internet: use the picture it stands for
        const real = new URL(src).searchParams.get("url");
        if (real && /^https:/.test(real)) src = real;
      } catch {}
      for (const a of ["srcset", "sizes", "loading", "crossorigin", "integrity"]) el.removeAttribute(a);
      if (src) el.setAttribute("src", src.startsWith("data:") ? src : asset(src));
    } else if (tag === "source") {
      gone.push(el);
    } else if (tag === "video") {
      if (from.poster) el.setAttribute("poster", asset(from.poster));
      for (const a of ["src", "autoplay"]) el.removeAttribute(a);
    } else if (tag === "canvas") {
      try {
        const img = document.createElement("img");
        for (const a of ["class", "id", "style"]) if (el.hasAttribute(a)) img.setAttribute(a, el.getAttribute(a));
        const box = from.getBoundingClientRect();
        img.width = box.width; img.height = box.height;
        img.src = from.toDataURL("image/webp", 0.8);
        el.replaceWith(img);
      } catch {}
    } else if (tag === "iframe") {
      const box = from.getBoundingClientRect(), div = document.createElement("div");
      div.setAttribute("style", "width:" + box.width + "px;max-width:100%;height:" + box.height + "px;background:#8882");
      el.replaceWith(div);
    } else if (tag === "a" || tag === "area") {
      const href = from.getAttribute("href");
      if (href !== null) {
        const to = new URL(from.href || href, location.href);
        el.setAttribute("data-preview-href", to.origin === here ? to.pathname + to.search + to.hash : to.href);
        el.setAttribute("href", "javascript:void(0)");
      }
      for (const a of ["target", "ping", "download"]) el.removeAttribute(a);
    } else if (tag === "form") {
      el.removeAttribute("action");
    } else if (tag === "image" || tag === "use") {
      for (const a of ["href", "xlink:href"]) {
        const v = el.getAttribute(a);
        if (v && !v.startsWith("#") && !v.startsWith("data:")) el.setAttribute(a, tag === "use" ? v : asset(v));
      }
    }
  });
  gone.forEach((el) => el.remove());
  for (const sheet of document.adoptedStyleSheets || []) {
    const style = document.createElement("style");
    style.textContent = css([...sheet.cssRules].map((r) => r.cssText).join("\n"));
    copy.querySelector("head").append(style);
  }
  return {
    html: "<!doctype html>\n" + copy.outerHTML, assets, title: document.title, text: document.body.innerText,
  };
}"""


def trees() -> dict[str, str]:
    """What the code is now, so submit.py can tell when a preview is older than the work."""
    found = {}
    for git in sorted(WORKSPACE.glob("*/.git")):
        path = str(git.parent)
        subprocess.run(["git", "-C", path, "add", "-A"], capture_output=True)
        found[path] = subprocess.run(["git", "-C", path, "write-tree"], capture_output=True, text=True).stdout.strip()
    return found


class Files:
    """The pages' images, fonts and styles, each once."""

    def __init__(self, request: object, origin: str):
        self.request, self.origin = request, origin
        self.names: dict[str, str] = {}
        self.kept: dict[str, dict] = {}
        self.size = 0

    def name(self, url: str, depth: int = 0) -> str:
        if url in self.names:
            return self.names[url]
        self.names[url] = ""  # a style that imports itself
        try:
            res = self.request.get(url, timeout=15_000)  # type: ignore[attr-defined]
            body, kind = (res.body(), res.headers.get("content-type", "").split(";")[0].strip().lower()) if res.ok else (b"", "")
        except Exception as e:
            print(f"Left out {url}: {str(e).splitlines()[0]}")
            return ""
        if kind not in TYPES:
            kind = BY_NAME.get(urlsplit(url).path.rsplit(".", 1)[-1].lower(), "")
        if not body or not kind:
            return ""
        if kind == "text/css" and depth < 5:
            body = self.css(body.decode("utf-8", errors="replace"), url, depth).encode()
        if self.size + len(body) > MAX_BYTES:
            print(f"Left out {url}: the preview is full")
            return ""
        name = f"{hashlib.sha256(body).hexdigest()[:16]}.{TYPES[kind]}"
        if name not in self.kept:
            self.size += len(body)
            self.kept[name] = {"type": kind, "data": base64.b64encode(body).decode()}
        self.names[url] = name
        return name

    def css(self, text: str, base: str, depth: int) -> str:
        def swap(m: re.Match) -> str:
            to = urljoin(base, (m[2] or m[4]).strip())
            if to.startswith(self.origin + "/"):
                to = self.name(to.partition("#")[0], depth + 1)
            return f'@import "{to}"' if m[4] else f'url("{to}")'

        return CSS_URL.sub(swap, text)


class Hub:
    """The Hub from the code on this machine, on a database of its own."""

    def __init__(self, data: str | None, role: str):
        self.data, self.role = data, role
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="hub-preview-"))
        self.dir.chmod(0o755)
        self.running: list[subprocess.Popen] = []
        self.secret = secrets.token_hex(32)
        self.sql = self.web = 0
        self.origin = ""

    def start(self, name: str, args: list[str], folder: pathlib.Path, env: dict[str, str], **more: object) -> None:
        log = (self.dir / f"{name}.log").open("wb")
        self.running.append(subprocess.Popen(args, cwd=folder, env={**os.environ, **env}, stdout=log, stderr=log, start_new_session=True, **more))  # type: ignore[call-overload]

    def fail(self, what: str, name: str) -> None:
        log = self.dir / f"{name}.log"
        tail = log.read_text(errors="replace")[-2500:] if log.exists() else ""
        sys.exit(f"{what}\n{tail}")

    def __enter__(self) -> "Hub":
        try:
            self.up()
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_: object) -> None:
        for p in reversed(self.running):
            try:
                os.killpg(p.pid, signal.SIGINT if p.args[0].endswith("postgres") else signal.SIGTERM)  # type: ignore[index, union-attr]
                p.wait(10)
            except (ProcessLookupError, PermissionError, subprocess.TimeoutExpired):
                p.kill()
        shutil.rmtree(self.dir, ignore_errors=True)

    def up(self) -> None:
        api, site = WORKSPACE / "backend", WORKSPACE / "frontend"
        for folder in (api, site):
            if not (folder / "node_modules").exists():
                print(f"Installing {folder.name}…")
                done = subprocess.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=folder, capture_output=True, text=True)
                if done.returncode:
                    sys.exit(f"npm ci failed in {folder}:\n{done.stderr[-2000:]}")
        self.sql, api_port, self.web = free_port(), free_port(), free_port()
        self.origin = f"http://localhost:{self.web}"
        self.database()
        url = f"postgres://postgres@127.0.0.1:{self.sql}/postgres"
        # The API runs the way a preview does: only the PREVIEW_ settings count, so it can reach nothing real.
        env = {"VERCEL_ENV": "preview", "PREVIEW_DATABASE_URL": url, "PREVIEW_DIRECT_DATABASE_URL": url, "PREVIEW_PORT": str(api_port),
               "PREVIEW_API_URL": self.origin, "PREVIEW_APP_URL": self.origin, "PREVIEW_CORS_ORIGINS": self.origin,
               "PREVIEW_DESK_PREVIEW_SECRET": self.secret, "PREVIEW_AUTH_SECRET": secrets.token_hex(32), "PREVIEW_LOG_LEVEL": "warn"}
        tsx = str(api / "node_modules/.bin/tsx")
        done = subprocess.run([tsx, "src/cli/migrate.ts", "--preview"], cwd=api, env={**os.environ, **env}, capture_output=True, text=True)
        if done.returncode:
            sys.exit(f"The database migrations don't run:\n{(done.stdout + done.stderr)[-2500:]}")
        self.start("api", [tsx, "src/server.ts"], api, env)
        self.start("website", [str(site / "node_modules/.bin/vite"), "--port", str(self.web), "--strictPort", "--host", "localhost"], site,
                   {"API_PROXY_TARGET": f"http://localhost:{api_port}", "VITE_API_URL": ""})
        for name, address in (("api", f"http://localhost:{api_port}/api/v1/health"), ("website", self.origin)):
            if not answers(address, 60):
                self.fail(f"The {name} doesn't start:", name)

    def database(self) -> None:
        """Postgres from npm (there is no other way to get one here), reachable only from this machine."""
        home = pathlib.Path(tempfile.gettempdir()) / "hub-preview-postgres"
        name = f"@embedded-postgres/linux-{'arm64' if platform.machine() in ('aarch64', 'arm64') else 'x64'}"
        native = home / "node_modules" / name / "native"
        if not (native / "bin/postgres").exists():
            home.mkdir(mode=0o755, exist_ok=True)
            done = subprocess.run(["npm", "install", "--prefix", str(home), "--no-audit", "--no-fund", "--foreground-scripts", f"{name}@17.12.0-beta.19"],
                                  cwd=home, capture_output=True, text=True)
            if done.returncode:
                sys.exit(f"Postgres couldn't be installed:\n{done.stderr[-2000:]}")
        data = self.dir / "database"
        data.mkdir(mode=0o700)
        as_user: dict[str, object] = {}
        if os.geteuid() == 0:  # Postgres refuses to run as root
            import pwd
            nobody = pwd.getpwnam("nobody")
            os.chown(data, nobody.pw_uid, nobody.pw_gid)
            as_user = {"user": nobody.pw_uid, "group": nobody.pw_gid, "extra_groups": []}
        env = {**os.environ, "LD_LIBRARY_PATH": str(native / "lib"), "LC_ALL": "C"}

        def run(*args: str) -> None:
            done = subprocess.run(args, env=env, cwd="/", capture_output=True, text=True, **as_user)  # type: ignore[call-overload]
            if done.returncode:
                sys.exit(f"Postgres couldn't be prepared:\n{done.stderr[-2000:]}")

        run(str(native / "bin/initdb"), "-D", str(data), "-U", "postgres", "-A", "trust", "-E", "UTF8", "--no-sync")
        # The Hub only talks to its database encrypted.
        run("openssl", "req", "-new", "-x509", "-days", "2", "-nodes", "-subj", "/CN=localhost", "-out", str(data / "server.crt"), "-keyout", str(data / "server.key"))
        os.chmod(data / "server.key", 0o600)
        self.start("database", [str(native / "bin/postgres"), "-D", str(data), "-p", str(self.sql), "-h", "127.0.0.1", "-k", "", "-c", "ssl=on", "-c", "fsync=off"],
                   pathlib.Path("/"), {"LD_LIBRARY_PATH": str(native / "lib"), "LC_ALL": "C"}, **as_user)
        until = time.monotonic() + 30
        while time.monotonic() < until:
            with socket.socket() as s:
                if s.connect_ex(("127.0.0.1", self.sql)) == 0:
                    return
            time.sleep(0.2)
        self.fail("The database doesn't start:", "database")

    def query(self, sql: str) -> None:
        """Runs SQL with the API's own database package."""
        script = ('import postgres from "postgres"; import { readFileSync } from "node:fs";'
                  'const db = postgres(process.env.PREVIEW_SQL_URL, { max: 1, ssl: "require", onnotice() {} });'
                  'try { await db.unsafe(readFileSync(0, "utf8")); } catch (e) { console.error(e.message, e.detail ?? ""); process.exitCode = 1; } finally { await db.end(); }')
        done = subprocess.run(["node", "--input-type=module", "-e", script], cwd=WORKSPACE / "backend", input=sql, text=True, capture_output=True,
                              env={**os.environ, "PREVIEW_SQL_URL": f"postgres://postgres@127.0.0.1:{self.sql}/postgres"})
        if done.returncode:
            sys.exit(f"That SQL doesn't run on the preview's database: {done.stderr.strip()[-1500:]}")

    def sign_in(self, context: object) -> None:
        """As the preview's own admin, through the door Coding desk previews have (backend coding.preview.ts)."""
        ticket = {"email": PERSON, "name": "Preview Admin", "branch": "preview", "until": int(time.time() * 1000) + 240_000, "nonce": secrets.token_hex(8)}
        body = base64.urlsafe_b64encode(json.dumps(ticket).encode()).decode().rstrip("=")
        mac = base64.urlsafe_b64encode(hmac.new(self.secret.encode(), f"desk-preview:{body}".encode(), hashlib.sha256).digest()).decode().rstrip("=")
        res = context.request.get(f"{self.origin}/api/v1/desk-preview/enter?{urlencode({'ticket': f'{body}.{mac}', 'to': '/'})}", max_redirects=0)  # type: ignore[attr-defined]
        if res.status != 302:
            self.fail(f"Couldn't sign in to the preview ({res.status}): {re.sub('<[^>]+>', ' ', res.text())[:500]}", "api")
        self.query(f"update users set role = '{self.role}', phone = '(312) 555-0100', title = 'Preview', onboarded_at = now(), tour_completed_at = now() "
                   f"where email = '{PERSON}'")
        if self.data:
            self.query(pathlib.Path(self.data).read_text())


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def answers(url: str, seconds: int) -> bool:
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            with urllib.request.urlopen(url, timeout=5) as res:
                if res.status < 500:
                    return True
        except OSError:
            pass
        time.sleep(0.3)
    return False


def press(page: object, name: str) -> None:
    """The button, tab or link with this name (its exact name first)."""
    for exact in (True, False):
        for role in ("button", "tab", "link", "menuitem"):
            found = page.get_by_role(role, name=name, exact=exact)  # type: ignore[attr-defined]
            for i in range(min(found.count(), 20)):
                if found.nth(i).is_visible():
                    if not found.nth(i).is_enabled():
                        raise LookupError(f'"{name}" is switched off on this page')
                    found.nth(i).click(timeout=10_000)
                    page.wait_for_timeout(800)  # type: ignore[attr-defined]
                    return
    raise LookupError(f'there is no button, tab or link named "{name}"')


def draw(origin: str, wanted: list[str], hub: Hub | None) -> None:
    from playwright.sync_api import sync_playwright

    pages, until = [], time.monotonic() + SECONDS
    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport={"width": WIDTH, "height": HEIGHT}, service_workers="block")
        if hub:
            hub.sign_in(context)
            warm = context.new_page()  # the website's packages are prepared on the first visit, and then it reloads
            warm.goto(origin, wait_until="load", timeout=90_000)
            quiet(warm, 15_000)
            warm.close()
        files = Files(context.request, origin)
        for want in wanted[:MAX_PAGES]:
            if time.monotonic() > until:
                print(f"Skipped {want}: out of time")
                continue
            path, *steps = [x.strip() for x in want.split(">>")]
            path = path if path.startswith("/") else f"/{path}"
            page = context.new_page()
            try:
                got = page.goto(origin + path, wait_until="load", timeout=60_000)
                if not got or got.status >= 400:
                    print(f"Skipped {want}: it answers {got.status if got else 'nothing'}")
                    continue
                quiet(page, 6000)
                for name in steps:
                    press(page, name)
                settle(page, scroll=not steps)
                drawn = page.evaluate(DRAW)
                landed = urlsplit(page.url).path
            except Exception as e:
                print(f"Skipped {want}: {str(e).splitlines()[0]}")
                continue
            finally:
                page.close()
            if hub and landed.startswith(("/login", "/admin-panel/login")):
                print(f"Skipped {want}: it asks to sign in")
                continue
            names = [files.name(u) for u in drawn["assets"]]
            html = re.sub(r"hub-asset:(\d+):", lambda m, n=names: n[int(m[1])] or "data:,", drawn["html"])
            if len(html.encode()) > MAX_HTML:
                print(f"Skipped {want}: the page is too big")
                continue
            pages.append({"path": " › ".join([path, *steps]), "title": drawn["title"], "html": html})
            print(f"Drew {want}" + (f" (it went to {landed})" if landed.rstrip("/") != path.split("?")[0].rstrip("/") else "")
                  + f". It says: {' '.join(drawn['text'].split())[:300]}")
        browser.close()
    if not pages:
        sys.exit("No page could be drawn.")
    OUT.write_text(json.dumps({"trees": trees(), "pages": pages, "files": files.kept}))
    print(f"Preview ready: {len(pages)} page(s). Read what each says above: an error, an empty list or a spinner is no use to the person who approves.")


def main() -> None:
    args, data, role = sys.argv[1:], None, "admin"
    while args and args[0] in ("--data", "--as") and len(args) > 1:
        if args[0] == "--data":
            data = args[1]
        else:
            role = args[1]
        args = args[2:]
    if not args or args[0].startswith("-") or role not in ROLES or (data and not pathlib.Path(data).is_file()):
        sys.exit(__doc__)
    if args[0].startswith("http"):
        if not re.match(r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/?$", args[0]):
            sys.exit("Only a website that runs on this machine.")
        draw(args[0].rstrip("/"), args[1:] or ["/"], None)
        return
    with Hub(data, role) as hub:
        draw(hub.origin, args, hub)


def quiet(page: object, ms: int) -> None:
    try:
        page.wait_for_load_state("networkidle", timeout=ms)  # type: ignore[attr-defined]
    except Exception:
        pass  # a site that never stops asking


def settle(page: object, scroll: bool = True) -> None:
    """Everything a person would see after scrolling through: pictures that load late and parts that fade in."""
    if scroll:
        tall = page.evaluate("""async () => {
          const rest = (ms) => new Promise((r) => setTimeout(r, ms)), step = innerHeight * 0.7;
          for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 30000); y += step) { scrollTo(0, y); await rest(120); }
          scrollTo(0, 0);
          return document.documentElement.scrollHeight;
        }""")  # type: ignore[attr-defined]
        page.set_viewport_size({"width": WIDTH, "height": max(HEIGHT, min(tall, 12_000))})  # type: ignore[attr-defined]
    page.wait_for_timeout(700)  # type: ignore[attr-defined]
    quiet(page, 3000)


if __name__ == "__main__":
    main()
`;
