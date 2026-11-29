"""(v36) Meowzter in the browser, end to end: a Hub, and a copy of Meowzter signed in to it. A browser signs
in on the website and opens /app/: it must reach that computer directly (WebRTC), load the library,
show covers and play and seek a song — and do the same again through the website when the direct line
is turned off. Then the two places together: what the computer plays shows in the browser, the
browser's buttons work it, the browser can take the music and hand it back. And the phone layout.

Run by run_all.sh; on its own: python3 tests/test_web.py PROFILE TMPDIR"""
import json, os, subprocess, sys, time, urllib.request, asyncio
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROFILE, T = sys.argv[1], sys.argv[2]
HUB, APP = "http://127.0.0.1:7912", "http://127.0.0.1:7896"
fails = []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)
def api(base, path, body=None):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json"})
    try: return json.loads(urllib.request.urlopen(r, timeout=60).read() or b"{}")
    except urllib.error.HTTPError as e: return {"HTTP": e.code}
procs = []
def run(args, env, log):
    p = subprocess.Popen(args, env={**os.environ, **env}, stdout=open(log, "w"), stderr=subprocess.STDOUT, cwd=ROOT); procs.append(p); return p

async def browser():
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        async def signed_in(relay=False, **ctx):
            c = await b.new_context(**ctx); pg = await c.new_page()
            await pg.goto(HUB + "/login"); await pg.wait_for_selector("#f")
            await pg.fill("#f [name=login]", "wes"); await pg.fill("#f [name=password]", "listen-together")
            await pg.click("#f button[type=submit]"); await pg.wait_for_timeout(700)
            if relay: await pg.evaluate("localStorage.setItem('mz.forceRelay','1')")
            await pg.goto(HUB + "/app/")
            await pg.wait_for_function("window.cdshelf && cdshelf.S.albums.length > 0", timeout=60000)
            return pg
        for relay in (False, True):
            tag = "through the website" if relay else "direct"
            pg = await signed_in(relay, viewport={"width": 1280, "height": 800})
            check(f"web ({tag}): connected", await pg.evaluate("cdshelf.WebLink.mode") == ("relay" if relay else "direct"))
            await pg.wait_for_timeout(1200)
            check(f"web ({tag}): covers", await pg.evaluate("[...document.querySelectorAll('.tile img')].filter(i => i.complete && i.naturalWidth > 0).length") >= 2)
            await pg.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)")
            await pg.wait_for_function("cdshelf.P.audio.currentTime > 0.5", timeout=20000)
            await pg.evaluate("cdshelf.P.seek(4)"); await pg.wait_for_timeout(1000)
            check(f"web ({tag}): plays and seeks", await pg.evaluate("cdshelf.P.audio.currentTime") > 4)
            check(f"web ({tag}): download banner", await pg.evaluate("!!document.querySelector('#getApp')"))
            await pg.evaluate("cdshelf.P.pause()"); await pg.wait_for_timeout(800); await pg.context.close()
        # the computer and the browser together
        app = await (await b.new_context(viewport={"width": 1280, "height": 760})).new_page()
        await app.goto(APP + "/"); await app.wait_for_function("window.cdshelf && cdshelf.S.albums.length > 0", timeout=60000)
        web = await signed_in(False, viewport={"width": 1280, "height": 760})
        await web.wait_for_function("cdshelf.Devices.on", timeout=20000); await app.wait_for_function("cdshelf.Devices.on", timeout=20000)
        await web.wait_for_timeout(1000)
        await app.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)")
        try: await web.wait_for_function("!!cdshelf.Devices.remote", timeout=15000)
        except Exception: pass
        check("devices: the browser shows what the computer plays", "Playing on" in (await web.evaluate("document.querySelector('#remoteBar')?.textContent || ''")))
        await web.click("#nextBtn"); await app.wait_for_timeout(1500)
        check("devices: the browser's next works the computer", await app.evaluate("cdshelf.P.idx") == 1)
        await web.evaluate("cdshelf.Devices.here()"); await web.wait_for_timeout(2500)
        check("devices: play here takes the music", await web.evaluate("!cdshelf.P.audio.paused") and await app.evaluate("cdshelf.P.audio.paused"))
        await web.evaluate("cdshelf.Devices.moveTo([...cdshelf.Devices.states.keys()].find(k => !k.startsWith('w-')))"); await app.wait_for_timeout(2500)
        check("devices: and hands it back", await app.evaluate("!cdshelf.P.audio.paused") and await web.evaluate("cdshelf.P.audio.paused"))
        await app.evaluate("cdshelf.P.pause()")
        # a phone
        ph = await signed_in(False, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        check("phone: phone layout", await ph.evaluate("document.documentElement.classList.contains('phone') && getComputedStyle(document.querySelector('.phone-nav')).display !== 'none'"))
        check("phone: two albums across", await ph.evaluate("cdshelf.Grid.cols") == 2)
        await b.close()

try:
    run([f"{ROOT}/target/{PROFILE}/meowzter-hub"], {"HUB_ADDR": "127.0.0.1:7912", "HUB_DATA": f"{T}/webhub", "HUB_PUBLIC_URL": HUB}, f"{T}/webhub.log")
    os.makedirs(f"{T}/wes", exist_ok=True)
    run([f"{ROOT}/target/{PROFILE}/cdshelf", f"{T}/lib", "--port", "7896", "--no-open"],
        {"CDSHELF_REMOTE_PORT": "48021", "CDSHELF_NO_UPNP": "1", "CDSHELF_FRIENDS_PORT": "47996", "CDSHELF_NO_TOOLS": "1", "CDSHELF_DATA": f"{T}/wes",
         "CDSHELF_WEB_DIR": f"{ROOT}/web", "CDSHELF_NET_MOCK": "http://127.0.0.1:7799"}, f"{T}/wes.log")
    end = time.time() + 60
    while time.time() < end:
        try: urllib.request.urlopen(APP + "/api/library", timeout=2); urllib.request.urlopen(HUB + "/api/config", timeout=2); break
        except Exception: time.sleep(0.5)
    check("hub: version", bool(api(HUB, "/api/config").get("version")))
    check("hub: signup", api(HUB, "/api/signup", {"username": "wes", "password": "listen-together"}).get("ok") is True)
    check("app: signs in", api(APP, "/api/hub/login", {"url": HUB, "login": "wes", "password": "listen-together"}).get("HTTP") is None)
    end = time.time() + 20
    while time.time() < end and not api(APP, "/api/hub/state").get("connected"): time.sleep(0.5)
    time.sleep(2)
    asyncio.run(browser())
finally:
    for p in procs: p.terminate()
print("web: all passed" if not fails else f"web: FAILED {fails}")
sys.exit(1 if fails else 0)
