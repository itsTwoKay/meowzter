"""Meowzter Hub, end to end: a Hub and two copies of Meowzter that can't reach each other directly
(CDSHELF_TEST_UNREACHABLE), which become friends by username and then talk, see each other and
share a listening party — all through the Hub. Then the website: sign up, and open the app from it.

Run by run_all.sh (which builds both); on its own: python3 tests/test_hub.py PROFILE TMPDIR"""
import json, os, subprocess, sys, time, urllib.request, urllib.parse, asyncio
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROFILE, T = sys.argv[1], sys.argv[2]
HUB, C, D = "http://127.0.0.1:7900", "http://127.0.0.1:7892", "http://127.0.0.1:7893"
CID, DID = "c0c0c0c0c0c0", "d0d0d0d0d0d0"
fails = []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)
def api(base, path, body=None, method=None, headers=None):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json", **(headers or {})}, method=method)
    try: return json.loads(urllib.request.urlopen(r, timeout=60).read() or b"{}")
    except urllib.error.HTTPError as e:
        try: return {"HTTP": e.code, **json.loads(e.read() or b"{}")}
        except Exception: return {"HTTP": e.code}
def wait(fn, secs=20):
    end = time.time() + secs
    while time.time() < end:
        v = fn()
        if v: return v
        time.sleep(0.5)
    return fn()

procs = []
def run(args, env, log):
    p = subprocess.Popen(args, env={**os.environ, **env}, stdout=open(log, "w"), stderr=subprocess.STDOUT, cwd=ROOT); procs.append(p); return p
try:
    run([f"{ROOT}/target/{PROFILE}/meowzter-hub"], {"HUB_ADDR": "127.0.0.1:7900", "HUB_DATA": f"{T}/hub", "HUB_PUBLIC_URL": HUB}, f"{T}/hub.log")
    for port, fport, me, other, name in ((7892, 47993, CID, DID, "Cee"), (7893, 47994, DID, CID, "Dee")):
        data = f"{T}/{name.lower()}"; os.makedirs(data, exist_ok=True)
        json.dump({"id": me, "name": name}, open(f"{data}/friends.json", "w"))
        run([f"{ROOT}/target/{PROFILE}/cdshelf", f"{T}/lib", "--port", str(port), "--no-open"],
            {"CDSHELF_REMOTE_PORT": str(fport + 10), "CDSHELF_NO_UPNP": "1", "CDSHELF_FRIENDS_PORT": str(fport), "CDSHELF_NO_TOOLS": "1", "CDSHELF_DATA": data,
             "CDSHELF_WEB_DIR": f"{ROOT}/web", "CDSHELF_NET_MOCK": "http://127.0.0.1:7799", "CDSHELF_TEST_UNREACHABLE": other}, f"{T}/{name.lower()}.log")
    def up(url):
        try: return urllib.request.urlopen(url, timeout=2).status == 200
        except Exception: return False
    for base in (HUB, C, D):
        wait(lambda: up(base + ("/api/health" if base == HUB else "/api/library")), 40)
    time.sleep(1)

    # accounts: one with an email, one without
    a = api(HUB, "/api/signup", {"username": "cee", "email": "cee@example.com", "password": "listen-together"})
    b = api(HUB, "/api/signup", {"username": "dee", "password": "listen-together"})
    check("hub: sign up with email", a.get("ok") and "token" not in a, a)
    check("hub: sign up without email", b.get("ok"), b)
    check("hub: username taken", api(HUB, "/api/signup", {"username": "CEE", "password": "whatever123"}).get("HTTP") == 409)
    check("hub: short password refused", api(HUB, "/api/signup", {"username": "eff", "password": "short"}).get("HTTP") == 400)
    check("hub: wrong password", api(HUB, "/api/dev/login", {"login": "dee", "password": "nope-nope"}).get("HTTP") == 401)
    check("hub: sign in by email", "token" in api(HUB, "/api/dev/login", {"login": "cee@example.com", "password": "listen-together"}))

    # both copies sign in
    for base, user in ((C, "cee"), (D, "dee")):
        s = api(base, "/api/hub/login", {"url": HUB, "login": user, "password": "listen-together"})
        check(f"app signs in ({user})", s.get("signed_in") and s.get("username") == user, s)
    check("apps connected", wait(lambda: api(C, "/api/hub/state").get("connected") and api(D, "/api/hub/state").get("connected"), 15))

    # a friend request by username, answered through the Hub (neither can reach the other)
    r = api(C, "/api/buddy/request", {"to": "dee"})
    check("request by username goes through the Hub", r.get("sent") == "hub", r)
    req = wait(lambda: next((x for x in api(D, "/api/buddy/state").get("requests", []) if x.get("via") == "hub"), None), 15)
    check("request arrives", bool(req) and req.get("user") == "cee", api(D, "/api/buddy/state").get("requests"))
    if req:
        acc = api(D, f"/api/buddy/requests/{req['id']}", {})
        check("accepted through the Hub", acc.get("id") == CID, acc)
    on = wait(lambda: next((f for f in api(C, "/api/buddy/state")["friends"] if f["id"] == DID and f["online"]), None), 25)
    check("friend online through the Hub", bool(on), api(C, "/api/buddy/state")["friends"])
    check("both see each other", wait(lambda: any(f["id"] == CID and f["online"] for f in api(D, "/api/buddy/state")["friends"]), 20))

    # messages and a library, sealed, through the Hub
    m = api(C, f"/api/buddy/msgs/{DID}", {"text": "hola, through the hub"})
    check("message sent", m.get("ok"), m)
    check("message received", wait(lambda: any(x.get("text") == "hola, through the hub" for x in api(D, f"/api/buddy/msgs/{CID}").get("messages", [])), 10))
    lib = api(D, f"/api/buddy/f/{CID}/library")
    check("friend's library through the Hub", len(lib.get("albums", [])) >= 1, str(lib)[:200])
    hubme = api(HUB, "/api/me", headers={"authorization": "Bearer " + api(HUB, "/api/dev/login", {"login": "cee", "password": "listen-together"})["token"]})
    check("website shows the friend", any(f["username"] == "dee" for f in hubme.get("friends", [])), hubme)
    raw = open(f"{T}/hub/hub.sqlite", "rb").read() + open(f"{T}/hub/hub.sqlite-wal", "rb").read() if os.path.exists(f"{T}/hub/hub.sqlite-wal") else b""
    check("the Hub never sees the message", b"through the hub" not in raw)

    # a listening party with a web link
    p = api(C, "/api/buddy/party", {})
    check("party has a web link", p.get("link", "").startswith(HUB + "/p/"), p)
    pid = p.get("link", "").rsplit("/", 1)[-1]
    check("party page answers", api(HUB, f"/api/party/{pid}").get("host") == "cee")
    j = api(D, "/api/buddy/join", {"link": p.get("link", "")})
    check("joined from the web link", j.get("host") == CID, j)
    check("listening along", api(D, "/api/buddy/state").get("listening") == CID)
    api(C, "/api/buddy/session", {"queue": [{"title": "Me Gusta"}], "pos": 12.5, "playing": True})
    their = wait(lambda: (api(D, "/api/buddy/session").get("their") or {}).get("queue"), 10)
    check("the host's queue arrives through the Hub", bool(their) and their[0]["title"] == "Me Gusta", their)
    api(D, "/api/buddy/listen", {"fid": ""})
    api(C, "/api/buddy/party", method="DELETE")
    check("party link ends", wait(lambda: api(HUB, f"/api/party/{pid}").get("HTTP") == 404, 10))

    # signing out lets go of the copy
    api(C, "/api/hub/logout", {})
    check("app signed out", not api(C, "/api/hub/state").get("signed_in"))

    # the website: sign up, then open Meowzter from it (it signs the app in to the new account)
    from playwright.async_api import async_playwright
    async def web():
        async with async_playwright() as pw:
            br = await pw.chromium.launch(); pg = await br.new_page()
            errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(HUB + "/signup"); await pg.wait_for_selector("#f")
            await pg.click(".seg button[data-m='0']")
            await pg.fill("input[name=username]", "webby"); await pg.fill("input[name=password]", "a-good-password")
            await pg.click("button[type=submit]"); await pg.wait_for_url("**/account", timeout=10000)
            await pg.wait_for_selector(".acct h1", timeout=10000)
            check("website: sign up lands on the account", "webby" in await pg.inner_text(".acct h1"), await pg.inner_text("main"))
            # (any other Meowzter running on this machine's usual ports isn't the one under test)
            import re as _re
            await pg.route(_re.compile(r"http://127\.0\.0\.1:77[0-9][0-9]/api/hub/ping.*"), lambda r: r.abort())
            await pg.goto(HUB + "/open"); await pg.wait_for_selector("#pf", timeout=30000)
            check("website: says when Meowzter isn't running", "isn't running" in await pg.inner_text("main"))
            await pg.fill("#pf input", "7892"); await pg.click("#pf button")
            await pg.wait_for_url("http://127.0.0.1:7892/**", timeout=10000)
            await pg.wait_for_function("window.cdshelf && cdshelf.S.albums", timeout=60000)
            await pg.wait_for_selector("[data-hubok]", timeout=10000)
            await pg.click("[data-hubok]")
            ok = await pg.wait_for_function("fetch('/api/hub/state').then(r => r.json()).then(s => s.signed_in && s.username === 'webby')", timeout=15000)
            check("website: Meowzter signed in from the website", bool(ok))
            check("website: no page errors", not errs, errs[:3])
            await br.close()
    asyncio.run(web())
finally:
    for p in procs: p.terminate()
print("FAILED:", fails) if fails else print("hub: all passed")
raise SystemExit(1 if fails else 0)
