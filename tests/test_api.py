"""API tests against the two copies run_all.sh starts (A on 7890, B on 7891)."""
import json, time, urllib.request, urllib.parse
A, B = "http://127.0.0.1:7890", "http://127.0.0.1:7891"
fails = []
def api(base, path, body=None, method=None):
    r = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None, headers={"content-type": "application/json"}, method=method)
    try: return json.loads(urllib.request.urlopen(r, timeout=60).read() or b"{}")
    except urllib.error.HTTPError as e: return {"HTTP": e.code, "error": e.read()[:200].decode(errors="replace")}
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)

lib = api(A, "/api/library")
check("library scanned", len(lib.get("albums", [])) >= 3, len(lib.get("albums", [])))

# friends: invite, accept, both sides sealed
for base, name in ((A, "Ana"), (B, "Ben")):
    api(base, "/api/buddy/settings", {"on": True, "name": name})
time.sleep(1)
code = api(A, "/api/buddy/invite", {})["code"]
acc = api(B, "/api/buddy/accept", {"code": code})
check("friend accepted", acc.get("name") == "Ana", acc)
time.sleep(8)
sa, sb = api(A, "/api/buddy/state"), api(B, "/api/buddy/state")
check("friends see each other online", sa["friends"] and sa["friends"][0]["online"] and sb["friends"][0]["online"], [f["online"] for f in sa["friends"]])
check("traffic is sealed", sa["friends"][0].get("sealed") and sb["friends"][0].get("sealed"))
fid = sa["friends"][0]["id"]
fl = api(A, f"/api/buddy/f/{fid}/library")
check("friend's shelf comes through sealed", len(fl.get("albums", [])) >= 3, str(fl)[:120])

# (v37) a shared playlist edited together, live: by song, pushed at once, who's looking
sh = api(A, "/api/buddy/shared", {"name": "Road trip", "members": [fid], "tracks": [{"artist": "Chrome Angels", "title": "Song 1"}]})
check("shared: songs get keys", all(t.get("k") for t in sh.get("tracks", [])), sh)
end = time.time() + 12
while time.time() < end and not any(x["id"] == sh["id"] for x in api(B, "/api/buddy/state")["shared"]): time.sleep(0.5)
bs = next((x for x in api(B, "/api/buddy/state")["shared"] if x["id"] == sh["id"]), None)
check("shared: friend has it", bs is not None)
# both add at the same moment: neither add is lost
api(A, f"/api/buddy/shared/{sh['id']}", {"ops": [{"op": "add", "items": [{"artist": "A", "title": "From Ana"}]}]}, "PUT")
api(B, f"/api/buddy/shared/{sh['id']}", {"ops": [{"op": "add", "items": [{"artist": "B", "title": "From Ben"}]}]}, "PUT")
mine = next(x for x in api(A, "/api/buddy/state")["shared"] if x["id"] == sh["id"])
check("shared: both adds land", [t["title"] for t in mine["tracks"]] == ["Song 1", "From Ana", "From Ben"], [t["title"] for t in mine["tracks"]])
check("shared: who changed it", mine.get("last", {}).get("by") == "Ben", mine.get("last"))
time.sleep(1.5)
theirs = next(x for x in api(B, "/api/buddy/state")["shared"] if x["id"] == sh["id"])
check("shared: friend has the change at once", theirs["v"] == mine["v"], (theirs["v"], mine["v"]))
k = {t["title"]: t["k"] for t in mine["tracks"]}
api(B, f"/api/buddy/shared/{sh['id']}", {"ops": [{"op": "move", "k": [k["From Ben"]], "before": k["Song 1"]}, {"op": "remove", "k": [k["From Ana"]]}]}, "PUT")
time.sleep(1.5)
mine = next(x for x in api(A, "/api/buddy/state")["shared"] if x["id"] == sh["id"])
check("shared: move and remove", [t["title"] for t in mine["tracks"]] == ["From Ben", "Song 1"], [t["title"] for t in mine["tracks"]])
api(A, f"/api/buddy/shared/{sh['id']}/here", {})
h = api(B, f"/api/buddy/shared/{sh['id']}/here", {})
check("shared: sees who else is looking", h.get("here") == ["Ana"], h)

# (v37) lyrics translated, and artists like one (for library radio)
tr = api(A, "/api/translate", {"lines": ["Hola mundo", "", "Adiós"], "to": "en"})
check("translate: lines", tr.get("lines") == ["[en] Hola mundo", "", "[en] Adiós"] and tr.get("from") == "es", tr)
check("related artists", "artists" in api(A, "/api/related-artists?artist=Chrome%20Angels"))

# play log and the year in review
t = time.time()
for i in range(3):
    api(A, "/api/plays/log", {"artist": "Chrome Angels", "title": "Song 1", "album": "Millennium Bug", "ms": 180000, "ts": int(t) - i * 86400})
api(A, "/api/plays/log", {"artist": "Velvet Static", "title": "Song 2", "album": "Night Bus", "ms": 200000})
st = api(A, f"/api/plays/stats?year={time.gmtime().tm_year}&tz=0")
check("stats count plays", st.get("plays", 0) >= 4, st.get("plays"))
check("top song first", st["songs"] and st["songs"][0]["title"] == "Song 1", st.get("songs", [])[:1])
check("streak counted", st["streak"]["days"] >= 3, st["streak"])
check("scrobbling status", "lastfm" in api(A, "/api/scrobble"))

# one download queue, and an album fetched by the server
d = api(A, "/api/downloads")
check("download queue answers", all(k in d for k in ("slsk", "ytdl", "torrents", "web")), list(d))
api(A, "/api/web/albums", {"album": "Streamed LP", "artist": "Mock Artist", "tracks": [{"title": f"Tune {i}", "src": "ytm", "id": f"tunesong00{i}", "no": i + 1} for i in range(3)]})
for _ in range(40):
    w = api(A, "/api/downloads")["web"][0]
    if w["state"] != "active": break
    time.sleep(1)
check("streamed album finished", w["state"] == "done" and w["done"] == 3, w)

# features added in v26
check("new releases answer", "albums" in api(A, "/api/releases?artists=Chrome%20Angels"))
check("remote pairing", "url" in api(A, "/api/remote/pair"))
check("update check answers", "current" in api(A, "/api/update/check"))
# (v29) a music folder on a drive that's pulled out: its albums stay, marked offline; back when it returns
import os, shutil
lb = api(B, "/api/library"); root = lb["roots"][0]
sd = root.rstrip("/\\") + "-sd"; shutil.rmtree(sd, ignore_errors=True); os.makedirs(sd)
first = sorted(d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d)))[0]
shutil.move(os.path.join(root, first), os.path.join(sd, first)); time.sleep(5)
api(B, "/api/roots", {"roots": [root, sd]}); time.sleep(3)
n_before = len(api(B, "/api/library")["albums"])
os.rename(sd, sd + "-out"); time.sleep(9)
l2 = api(B, "/api/library"); off = [a for a in l2["albums"] if a.get("off")]
check("unplugged drive: albums kept", len(l2["albums"]) == n_before, (n_before, len(l2["albums"])))
check("unplugged drive: marked offline", len(off) >= 1, [a["title"] for a in l2["albums"]])
os.rename(sd + "-out", sd); time.sleep(9)
l3 = api(B, "/api/library")
check("drive back: online again", not any(a.get("off") for a in l3["albums"]) and len(l3["albums"]) == n_before)
shutil.move(os.path.join(sd, first), os.path.join(root, first)); api(B, "/api/roots", {"roots": [root]}); shutil.rmtree(sd, ignore_errors=True)
# (v30) colours and backdrops made by the server; image sizes for the artwork finder
lib = api(A, "/api/library"); arted = [a for a in lib["albums"] if a.get("has_art")]
if arted:
    a0 = arted[0]; cs = api(A, "/api/colors?ids=" + ",".join(a["id"] for a in arted[:3]))
    k = f'{a0["id"]}:{a0["art_v"]}'
    check("album colours from the server", k in cs and cs[k].get("v") == 2 and cs[k]["c"].startswith("rgb("), list(cs)[:2])
    check("album colours kept", k in api(A, "/api/colors"))
    bd = urllib.request.urlopen(f'{A}/api/backdrop/{a0["id"]}?v={a0["art_v"]}', timeout=60)
    body = bd.read()
    check("album backdrop", bd.headers["content-type"] == "image/jpeg" and body[:2] == b"\xff\xd8" and len(body) > 2000, len(body))
    sz = api(A, "/api/lookup/imgsize?u=" + urllib.parse.quote(f'{A}/api/cover/{a0["id"]}'))
    check("artwork size check", sz.get("w", 0) > 0 and sz.get("h", 0) > 0, sz)
else:
    check("album colours from the server", False, "no covers in the fixtures")
# (v38) the helper tools update from Settings, and Meowzter's YouTube settings come from GitHub
tl = api(A, "/api/tools")
check("tools: listed", [t["id"] for t in tl.get("tools", [])] == ["ytdlp", "deno", "ffmpeg"], tl)
api(A, "/api/tools/update", {"id": "all"})
end = time.time() + 30
while time.time() < end:
    tl = {t["id"]: t for t in api(A, "/api/tools")["tools"]}
    if tl["ytdlp"]["version"] == "2099.01.02" and tl["deno"]["version"] == "9.9.9" and not tl["ytdlp"]["busy"] and not tl["deno"]["busy"]: break
    time.sleep(0.5)
check("tools: yt-dlp updated", tl["ytdlp"]["version"] == "2099.01.02" and tl["ytdlp"]["current"], tl["ytdlp"])
check("tools: Deno fetched", tl["deno"]["version"] == "9.9.9" and tl["deno"]["current"], tl["deno"])
yc = api(A, "/api/tools/youtube", {})
check("youtube settings from GitHub", yc.get("changed") and yc.get("v") == 7, yc)
# with yt-dlp first, it fetches the song itself and it's sent on as it arrives
pl = api(A, "/api/web/play", {"src": "ytm", "id": "ytdlpsong01", "artist": "Mock Artist", "title": "Through yt-dlp"})
check("yt-dlp: song opens", pl.get("key") and pl.get("size", 0) > 100000, pl)
if pl.get("url"):
    got = urllib.request.urlopen(A + pl["url"], timeout=60).read()
    check("yt-dlp: whole song comes through", len(got) == pl["size"], (len(got), pl.get("size")))
bad_ = api(A, "/api/web/play", {"src": "ytm", "id": "failsong001", "artist": "x", "title": "fail"})
check("yt-dlp: its error is shown", "unavailable" in str(bad_.get("error", "")), bad_)

print("FAILED:", fails) if fails else print("api: all passed")
raise SystemExit(1 if fails else 0)
