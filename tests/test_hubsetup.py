"""'Run your own Hub', end to end, without touching DigitalOcean: a stand-in for its API (port 7801),
a real SSH server on this machine (port 2222) standing in for the Droplet, and the app's wizard
driven in a browser. The 'install' starts the uploaded Hub on port 7802 instead of installing it.

python3 tests/test_hubsetup.py PROFILE TMPDIR"""
import json, os, subprocess, sys, time, threading, urllib.request, asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROFILE, T = sys.argv[1], sys.argv[2]
APP = "http://127.0.0.1:7894"
fails = []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)
def api(base, path, body=None, method=None):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json"}, method=method)
    try: return json.loads(urllib.request.urlopen(r, timeout=60).read() or b"{}")
    except urllib.error.HTTPError as e:
        try: return {"HTTP": e.code, **json.loads(e.read() or b"{}")}
        except Exception: return {"HTTP": e.code}

# ---- the SSH server (the "Droplet")
sd = f"{T}/sshd"; os.makedirs(sd, exist_ok=True)
try: os.makedirs("/run/sshd", exist_ok=True)
except PermissionError: pass
AUTH = f"{sd}/authorized_keys"; open(AUTH, "w").close(); os.chmod(AUTH, 0o600)
subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", f"{sd}/host_key"], check=True)
open(f"{sd}/sshd_config", "w").write(f"Port 2222\nListenAddress 127.0.0.1\nHostKey {sd}/host_key\nAuthorizedKeysFile {AUTH}\nPermitRootLogin prohibit-password\nPasswordAuthentication no\nPidFile {sd}/pid\nStrictModes no\nUsePAM no\nSubsystem sftp /usr/lib/openssh/sftp-server\n")
procs = [subprocess.Popen(["/usr/sbin/sshd", "-D", "-e", "-f", f"{sd}/sshd_config"], stdout=open(f"{sd}/log", "w"), stderr=subprocess.STDOUT)]
# (a machine where a test SSH server can't start — some CI runners — skips this test)
import socket
for _ in range(25):
    try: socket.create_connection(("127.0.0.1", 2222), timeout=0.5).close(); break
    except OSError: time.sleep(0.2)
else:
    print("hubsetup: skipped (couldn't start a test SSH server here)"); procs[0].terminate(); raise SystemExit(0)

# ---- the stand-in DigitalOcean
DO = {"keys": [], "droplets": {}, "polls": 0, "created": [], "deleted": []}
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, obj=None):
        b = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def ok(self):
        if self.headers.get("authorization") != "Bearer good-token": self.send(401, {"id": "unauthorized", "message": "Unable to authenticate you"}); return False
        return True
    def body(self):
        n = int(self.headers.get("content-length") or 0); return json.loads(self.rfile.read(n) or b"{}")
    def do_GET(self):
        if not self.ok(): return
        p = self.path.split("?")[0]
        if p == "/v2/account": return self.send(200, {"account": {"status": "active"}})
        if p == "/v2/account/keys": return self.send(200, {"ssh_keys": DO["keys"]})
        if p == "/v2/sizes": return self.send(200, {"sizes": [
            {"slug": "s-1vcpu-512mb-10gb", "memory": 512, "price_monthly": 4.0, "available": True, "regions": ["nyc3", "tor1", "lon1", "blr1"]},
            {"slug": "s-1vcpu-1gb", "memory": 1024, "price_monthly": 6.0, "available": True, "regions": ["nyc3", "sfo3", "tor1", "lon1", "ams3", "fra1"]}]})
        if p == "/v2/droplets": return self.send(200, {"droplets": [d for d in DO["droplets"].values()]})
        if p.startswith("/v2/droplets/"):
            d = DO["droplets"].get(int(p.rsplit("/", 1)[1]))
            if not d: return self.send(404, {"message": "not found"})
            DO["polls"] += 1
            if DO["polls"] >= 2: d["status"] = "active"; d["networks"] = {"v4": [{"type": "private", "ip_address": "10.0.0.5"}, {"type": "public", "ip_address": "127.0.0.1"}]}
            return self.send(200, {"droplet": d})
        if p == "/v2/domains": return self.send(200, {"domains": []})
        self.send(404, {"message": "no"})
    def do_POST(self):
        if not self.ok(): return
        b = self.body()
        if self.path == "/v2/account/keys":
            k = {"id": 77, "name": b["name"], "public_key": b["public_key"]}; DO["keys"].append(k)
            open(AUTH, "a").write(b["public_key"] + "\n")
            return self.send(201, {"ssh_key": k})
        if self.path == "/v2/droplets":
            DO["created"].append(b)
            d = {"id": 4242, "name": b["name"], "status": "new", "tags": b["tags"], "networks": {"v4": []}}
            DO["droplets"][4242] = d; DO["polls"] = 0
            return self.send(202, {"droplet": d})
        self.send(404, {"message": "no"})
    def do_DELETE(self):
        if not self.ok(): return
        i = int(self.path.rsplit("/", 1)[1]); DO["deleted"].append(i); DO["droplets"].pop(i, None)
        self.send_response(204); self.send_header("content-length", "0"); self.end_headers()
srv = ThreadingHTTPServer(("127.0.0.1", 7801), H); threading.Thread(target=srv.serve_forever, daemon=True).start()

try:
    data = f"{T}/eee"; os.makedirs(data, exist_ok=True)
    procs.append(subprocess.Popen([f"{ROOT}/target/{PROFILE}/cdshelf", f"{T}/lib", "--port", "7894", "--no-open"],
        env={**os.environ, "CDSHELF_REMOTE_PORT": "48005", "CDSHELF_NO_UPNP": "1", "CDSHELF_FRIENDS_PORT": "47995", "CDSHELF_NO_TOOLS": "1", "CDSHELF_DATA": data,
             "CDSHELF_WEB_DIR": f"{ROOT}/web", "CDSHELF_NET_MOCK": "http://127.0.0.1:7799", "CDSHELF_TEST_DEPLOY": "1", "CDSHELF_TEST_DEPLOY_DIR": f"{T}/remote"},
        stdout=open(f"{T}/eee.log", "w"), stderr=subprocess.STDOUT, cwd=ROOT))
    for _ in range(80):
        try: urllib.request.urlopen(APP + "/api/library", timeout=2); break
        except Exception: time.sleep(0.5)
    check("the app has the Hub to upload", api(APP, "/api/hubsetup/state").get("can") is True)

    # a token that doesn't work stops at the first step
    api(APP, "/api/hubsetup/start", {"token": "nope", "region": "nyc3", "memory": 512, "username": "kay", "password": "a-good-password", "addr": {"kind": "domain", "host": "localhost"}})
    st = None
    for _ in range(40):
        st = api(APP, "/api/hubsetup/state")
        if not st.get("running"): break
        time.sleep(0.5)
    check("a bad token is caught", "didn't accept that token" in (st or {}).get("error", ""), st)

    from playwright.async_api import async_playwright
    async def ui():
        async with async_playwright() as pw:
            br = await pw.chromium.launch(); pg = await br.new_page(viewport={"width": 1400, "height": 900})
            errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(APP + "/"); await pg.wait_for_function("window.cdshelf && cdshelf.S.albums", timeout=60000)
            # (v36) regular users don't see it any more; it opens from code (Meowzter's own server is set up already)
            await pg.evaluate("cdshelf.Settings.open('account')"); await pg.wait_for_timeout(500)
            check("no server wizard for everyone", await pg.evaluate("!document.querySelector('[data-hub=own]')"))
            await pg.evaluate("cdshelf.HubSetup.open()"); await pg.wait_for_selector("#hsForm")
            await pg.screenshot(path=f"{T}/wizard.png")
            await pg.fill("#hsForm [name=token]", "good-token")
            await pg.click("[data-hsaddr=domain]"); await pg.fill("#hsForm [name=host]", "localhost")
            await pg.fill("#hsForm [name=username]", "kay"); await pg.fill("#hsForm [name=password]", "a-good-password")
            await pg.click("#hsForm button[type=submit]")
            await pg.wait_for_selector(".hs-steps", timeout=10000)
            await pg.wait_for_timeout(2500); await pg.screenshot(path=f"{T}/wizard_run.png")
            await pg.wait_for_function("document.querySelector('#hsRun h3')?.textContent.includes('ready') || document.querySelector('#hsRun .err')", timeout=180000)
            await pg.screenshot(path=f"{T}/wizard_done.png")
            check("wizard: Hub ready", "ready" in await pg.inner_text("#hsRun h3"), await pg.inner_text("#hsRun"))
            await pg.click("#hsRun [data-dlg-x]"); await pg.wait_for_timeout(800)
            check("wizard: Settings shows the server", await pg.evaluate("!!document.querySelector('.hs-srv')"))
            await pg.screenshot(path=f"{T}/wizard_after.png", clip={"x": 300, "y": 0, "width": 800, "height": 320})
            check("wizard: no page errors", not errs, errs[:3])
            await br.close()
    asyncio.run(ui())
    check("the $4 plan was picked", DO["created"] and DO["created"][-1]["size"] == "s-1vcpu-512mb-10gb" and DO["created"][-1]["image"] == "ubuntu-24-04-x64", DO["created"])
    check("this computer's key went to the server", len(DO["keys"]) == 1 and DO["created"][-1]["ssh_keys"] == [77])
    hs = api(APP, "/api/hub/state")
    check("signed in to the new Hub", hs.get("signed_in") and hs.get("username") == "kay" and hs.get("url") == "http://localhost:7802", hs)
    check("the Hub runs on the server", urllib.request.urlopen("http://127.0.0.1:7802/api/health", timeout=5).read() == b"ok")

    # running it again uses the same server
    api(APP, "/api/hubsetup/start", {"token": "good-token", "region": "nyc3", "memory": 512, "username": "kay", "password": "a-good-password", "addr": {"kind": "domain", "host": "localhost"}})
    for _ in range(120):
        st = api(APP, "/api/hubsetup/state")
        if not st.get("running"): break
        time.sleep(0.5)
    check("again: no second server", st.get("done") and len(DO["created"]) == 1, (st, len(DO["created"])))

    # update needs no token
    api(APP, "/api/hubsetup/update", {})
    for _ in range(120):
        st = api(APP, "/api/hubsetup/state")
        if not st.get("running"): break
        time.sleep(0.5)
    check("update", st.get("done") == "http://localhost:7802" and not st.get("error"), st)

    # delete
    check("delete needs the right token", "error" in api(APP, "/api/hubsetup/remove", {"token": "nope"}))
    r = api(APP, "/api/hubsetup/remove", {"token": "good-token"})
    check("deleted", DO["deleted"] == [4242] and not r.get("server"), r)
finally:
    for p in procs: p.terminate()
    subprocess.run(["pkill", "-x", "hub-run"])
    srv.shutdown()
print("FAILED:", fails) if fails else print("hubsetup: all passed")
raise SystemExit(1 if fails else 0)
