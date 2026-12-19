"""(v36) Meowzter in the browser, end to end: a Hub, and a copy of Meowzter signed in to it. A browser signs
in on the website and opens /app/: it must reach that computer directly (WebRTC), load the library,
show covers and play and seek a song — and do the same again through the website when the direct line
is turned off. Then the two places together: what the computer plays shows in the browser, the
browser's buttons work it, the browser can take the music and hand it back. And the phone layout.

Run by run_all.sh; on its own: python3 tests/test_web.py PROFILE TMPDIR"""
import glob, json, os, subprocess, sys, time, urllib.request, asyncio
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
        # (v37) on the home screen: the page names its manifest, which has the icons
        man = await ph.evaluate("fetch(document.querySelector('link[rel=manifest]').href).then(r => r.json())")
        check("install: manifest", man.get("display") == "standalone" and man.get("start_url") == "/app/" and len(man.get("icons", [])) >= 2)
        check("install: icon", await ph.evaluate("fetch('/app/icon-512.png').then(r => r.ok && r.headers.get('content-type') === 'image/png')"))
        check("install: lock-screen progress", await ph.evaluate("typeof navigator.mediaSession?.setPositionState === 'function'"))
        # (v37) keep an album on this device, then play it with the computer gone
        await ph.evaluate("cdshelf.Keep.keep(cdshelf.S.albums[0])")
        check("offline: album kept", await ph.evaluate("cdshelf.Keep.has(cdshelf.S.albums[0].id) && cdshelf.Keep.bytes > 0"))
        n = await ph.evaluate("caches.open('mz-keep').then(c => c.keys()).then(k => k.filter(r => r.url.includes('/api/stream/')).length)")
        check("offline: songs in the browser", n == len(await ph.evaluate("cdshelf.S.albums[0].tracks")), n)
        procs[1].terminate(); procs[1].wait(10); await ph.wait_for_timeout(1500)
        await ph.goto(HUB + "/app/")
        # (v39) the computer is off: the app opens by itself, playing what's in this browser (here, what was kept)
        try: await ph.wait_for_function("window.cdshelf && cdshelf.WebLink.mode === 'local' && cdshelf.S.albums.length > 0", timeout=45000)
        except Exception:
            await ph.screenshot(path=f"{T}/offline-fail.png"); print("screen:", await ph.evaluate("document.querySelector('#webScreen')?.innerText"), await ph.evaluate("window.cdshelf?.WebLink.mode")); raise
        check("computer off: opens on its own, with what's kept", await ph.evaluate("cdshelf.WebLink.why") in ("off", "offline") and await ph.evaluate("cdshelf.S.albums.length") == 1)
        await ph.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)")
        try: await ph.wait_for_function("cdshelf.P.audio.currentTime > 0.5", timeout=15000)
        except Exception: pass
        await ph.evaluate("cdshelf.P.seek(3)"); await ph.wait_for_timeout(800)
        check("computer off: plays and seeks", await ph.evaluate("cdshelf.P.audio.currentTime") > 3)
        await ph.evaluate("cdshelf.P.pause()")
        # and with no internet at all: the app itself opens from the browser
        await ph.context.set_offline(True)
        await ph.goto(HUB + "/app/")
        await ph.wait_for_function("window.cdshelf && cdshelf.WebLink.mode === 'local' && cdshelf.S.albums.length > 0", timeout=30000)
        check("offline: opens with no internet", True)
        # (v39) a guest: no account, and the app works on its own with songs added to the browser
        g = await (await b.new_context(viewport={"width": 1200, "height": 800})).new_page()
        await g.goto(HUB + "/app/")
        await g.wait_for_function("window.cdshelf && cdshelf.WebLink.mode === 'local'", timeout=30000)
        check("guest: opens without signing in", await g.evaluate("cdshelf.WebLink.guest") is True and await g.locator("[data-ladd=files]").count() == 1)
        song = next(glob.iglob(f"{T}/lib/**/*.mp3", recursive=True))
        async with g.expect_file_chooser() as fc: await g.click("[data-ladd=files]")
        await (await fc.value).set_files([song])
        await g.wait_for_function("cdshelf.S.albums.length === 1 && !cdshelf.S.scanning", timeout=20000)
        await g.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)")
        try: await g.wait_for_function("cdshelf.P.audio.currentTime > 0.5", timeout=15000)
        except Exception: pass
        check("guest: a song added here plays", await g.evaluate("cdshelf.P.audio.currentTime") > 0.5)
        await g.reload(); await g.wait_for_function("window.cdshelf && cdshelf.S.albums.length === 1", timeout=30000)
        check("guest: it's still there next time", True)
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
