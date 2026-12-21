"""(v39) Meowzter as a home server: `cdshelf --server` with no window. The website gives a one-time code
(Account → Home server); the server signs in with it, shows on the account as one of your computers,
and the browser version plays from it. Also: a used code doesn't work twice, --help explains the mode,
and the account page shows the code with the commands.

Run by run_all.sh; on its own: python3 tests/test_homeserver.py PROFILE TMPDIR"""
import asyncio, http.cookiejar, json, os, subprocess, sys, time, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROFILE, T = sys.argv[1], sys.argv[2]
HUB, SRV = "http://127.0.0.1:7913", "http://127.0.0.1:7897"
BIN = f"{ROOT}/target/{PROFILE}/cdshelf"
fails = []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)
jar = http.cookiejar.CookieJar()
web = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
def api(path, body=None, base=HUB, opener=web):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json"}, method="POST" if body is not None else "GET")
    try: return json.loads(opener.open(r, timeout=30).read() or b"{}")
    except urllib.error.HTTPError as e: return {"HTTP": e.code}

procs = []
ENV = {"CDSHELF_REMOTE_PORT": "48031", "CDSHELF_NO_UPNP": "1", "CDSHELF_FRIENDS_PORT": "47997", "CDSHELF_NO_TOOLS": "1", "CDSHELF_NO_UPDATE": "1",
       "CDSHELF_DATA": f"{T}/homesrv", "CDSHELF_WEB_DIR": f"{ROOT}/web", "CDSHELF_NET_MOCK": "http://127.0.0.1:7799"}

async def browser():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pg = await (await b.new_context(viewport={"width": 1200, "height": 800})).new_page()
        await pg.goto(HUB + "/login"); await pg.wait_for_selector("#f")
        await pg.fill("#f [name=login]", "kit"); await pg.fill("#f [name=password]", "always-on-music")
        await pg.click("#f button[type=submit]"); await pg.wait_for_timeout(800)
        # the account page: the code and the commands
        await pg.goto(HUB + "/account"); await pg.wait_for_selector("#hsCode")
        await pg.click("#hsCode"); await pg.wait_for_function("/[A-Z0-9]{4}/.test(document.querySelector('#hsOut')?.textContent || '')", timeout=10000)
        txt = await pg.inner_text("#hsOut")
        check("account: a code with the commands", "--server --link" in txt and "--install-service" in txt, txt[:200])
        # the browser version plays from the home server
        await pg.goto(HUB + "/app/")
        await pg.wait_for_function("window.cdshelf && cdshelf.S.albums.length > 0", timeout=60000)
        check("web: plays from the home server", await pg.evaluate("cdshelf.WebLink.mode") in ("direct", "relay"), await pg.evaluate("cdshelf.WebLink.mode"))
        await pg.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)")
        try: await pg.wait_for_function("cdshelf.P.audio.currentTime > 0.5", timeout=20000)
        except Exception: pass
        check("web: a song from the home server plays", await pg.evaluate("cdshelf.P.audio.currentTime") > 0.5)
        await b.close()

try:
    procs.append(subprocess.Popen([f"{ROOT}/target/{PROFILE}/meowzter-hub"], env={**os.environ, "HUB_ADDR": "127.0.0.1:7913", "HUB_DATA": f"{T}/homehub", "HUB_PUBLIC_URL": HUB}, stdout=open(f"{T}/homehub.log", "w"), stderr=subprocess.STDOUT))
    for _ in range(60):
        try: urllib.request.urlopen(HUB + "/api/config", timeout=2); break
        except Exception: time.sleep(0.5)
    h = subprocess.run([BIN, "--help"], capture_output=True, text=True, timeout=20).stdout
    check("--help explains the home server", "--server" in h and "--install-service" in h)
    check("hub: signup", api("/api/signup", {"username": "kit", "password": "always-on-music"}).get("ok") is True)
    api("/api/login", {"login": "kit", "password": "always-on-music"})
    code = api("/api/link?short=1", {}).get("code", "")
    check("website: a short code", len(code) == 9 and code[4] == "-", code)
    os.makedirs(ENV["CDSHELF_DATA"], exist_ok=True)
    srv = subprocess.Popen([BIN, "--server", f"{T}/lib", "--port", "7897", "--link", code.lower(), "--hub", HUB], env={**os.environ, **ENV},
                           stdin=subprocess.DEVNULL, stdout=open(f"{T}/homesrv.log", "w"), stderr=subprocess.STDOUT, cwd=ROOT)
    procs.append(srv)
    end = time.time() + 60; out = ""
    while time.time() < end:
        out = open(f"{T}/homesrv.log").read()
        if "Ready." in out or "Couldn't sign in" in out: break
        time.sleep(0.5)
    check("server: signs in with the code", "Signed in as kit" in out and "Ready." in out, out[-400:])
    check("server: no window or browser", "running at" in out)
    for _ in range(40):
        devs = api("/api/acct/devices").get("devices", [])
        if any(d.get("online") for d in devs): break
        time.sleep(0.5)
    check("account: the home server is online", any(d.get("online") for d in devs), devs)
    check("a used code doesn't work again", api("/api/dev/link", {"code": code}, opener=urllib.request.build_opener()).get("HTTP") in (400, 401, 403, 404))
    asyncio.run(browser())
    # started again (as the service would, after a restart): still signed in, without a code
    srv.terminate(); srv.wait(10)
    srv = subprocess.Popen([BIN, "--server", "--port", "7897", "--hub", HUB], env={**os.environ, **ENV}, stdin=subprocess.DEVNULL, stdout=open(f"{T}/homesrv2.log", "w"), stderr=subprocess.STDOUT, cwd=ROOT)
    procs.append(srv)
    end = time.time() + 40; out = ""
    while time.time() < end:
        out = open(f"{T}/homesrv2.log").read()
        if "Ready." in out or "Not signed in" in out: break
        time.sleep(0.5)
    check("server: stays signed in after a restart", "Ready." in out and "Not signed in" not in out, out[-300:])
finally:
    for p in procs: p.terminate()
print("home server: all passed" if not fails else f"home server: FAILED {fails}")
sys.exit(1 if fails else 0)
