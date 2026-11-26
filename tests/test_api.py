"""API tests against the two copies run_all.sh starts (A on 7890, B on 7891)."""
import json, time, urllib.request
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
print("FAILED:", fails) if fails else print("api: all passed")
raise SystemExit(1 if fails else 0)
