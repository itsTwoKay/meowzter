import socket, http.server, socketserver, json, random, os, sys, urllib.parse, time
"""A stand-in for the internet in tests: YouTube Music, SoundCloud, Last.fm, oEmbed… (port 7799)."""
SP = os.environ.get("MOCK_DIR") or os.path.dirname(os.path.abspath(__file__))
if not os.path.exists(os.path.join(SP, "song.m4a")):
    import subprocess
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=180", "-c:a", "aac", "-b:a", "128k", os.path.join(SP, "song.m4a")], check=True)
SONG = open(os.path.join(SP, "song.m4a"), "rb").read()
FLAKY = os.environ.get("FLAKY", "1") == "1"
PLAYERS = []
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); body = self.rfile.read(n)
        u = urllib.parse.urlparse(self.path)
        if u.path.endswith("/youtubei/v1/player"):
            req = json.loads(body or b"{}"); vid = req.get("videoId", "x"); cl = req["context"]["client"]
            name = cl.get("clientName"); PLAYERS.append((name, cl.get("clientVersion"), self.path.split("/")[2], bool(cl.get("visitorData"))))
            if os.environ.get("NO_VISION") == "1" and name == "VISIONOS":
                return self.send(200, {"playabilityStatus": {"status": "UNPLAYABLE", "reason": "no"}})
            time.sleep(0.15)
            return self.send(200, {"playabilityStatus": {"status": "OK"}, "streamingData": {"adaptiveFormats": [{"itag": 140, "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "bitrate": 128000, "contentLength": str(len(SONG)), "url": f"https://rr1---sn-test.googlevideo.com/videoplayback?id={vid}&c={name}"}]}})
        if u.path.endswith("/youtubei/v1/search"):
            req = json.loads(body or b"{}"); q = req.get("query", ""); params = req.get("params", "")
            pt = lambda t: {"browseEndpointContextSupportedConfigs": {"browseEndpointContextMusicConfig": {"pageType": t}}}
            if params.startswith("EgWKAQIY"):
                item = {"musicResponsiveListItemRenderer": {"flexColumns": [{"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": q.split(" ", 1)[-1]}]}}}], "navigationEndpoint": {"browseEndpoint": {"browseId": "MPREmock" + str(abs(hash(q)) % 1000)}}}}
                return self.send(200, {"contents": [item]})
            parts = q.split(" ", 1); artist = parts[0]; title = parts[1] if len(parts) > 1 else q
            vid = ("v" + str(abs(hash(q)) % 10**10)).ljust(11, "x")[:11]
            item = {"musicResponsiveListItemRenderer": {"flexColumns": [
                {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": title}]}}},
                {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": artist, "navigationEndpoint": {"browseEndpoint": pt("MUSIC_PAGE_TYPE_ARTIST")}}, {"text": " • "}, {"text": "Mock Album", "navigationEndpoint": {"browseEndpoint": pt("MUSIC_PAGE_TYPE_ALBUM")}}, {"text": " • "}, {"text": "3:00"}]}}}],
                "playlistItemData": {"videoId": vid}, "thumbnail": {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": [{"url": "https://lh3.googleusercontent.com/mock" + vid + "=w60-h60-l90-rj"}]}}}}}
            return self.send(200, {"contents": [item]})
        if u.path.endswith("/youtubei/v1/browse"):
            return self.send(200, {"x": "blah OLAK5uy_mockPlaylist123 blah"})
        if u.path.endswith("/youtubei/v1/music/get_search_suggestions"):
            q = json.loads(body or b"{}").get("input", "")
            row = lambda t, sub, vid=None, br=None: {"musicResponsiveListItemRenderer": {"flexColumns": [{"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": t}]}}}, {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": sub}]}}}],
                **({"navigationEndpoint": {"browseEndpoint": {"browseId": br}}} if br else {}), **({"overlay": {"x": {"watchEndpoint": {"videoId": vid}}}} if vid else {})}}
            return self.send(200, {"contents": [{"searchSuggestionsSectionRenderer": {"contents": [{"searchSuggestionRenderer": {"suggestion": {"runs": [{"text": q + " songs"}]}}}, {"searchSuggestionRenderer": {"suggestion": {"runs": [{"text": q + " live"}]}}}]}},
                {"searchSuggestionsSectionRenderer": {"contents": [row(q.title() + " Band", "Artist • 2M monthly audience", br="UCx"), row(q.title() + " Hit", "Song • " + q.title() + " Band", vid="vidhit1"), row(q.title() + " LP", "Album • " + q.title() + " Band • 2020", br="MPREx")]}}]})
        return self.send(404, {"error": "no"})
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.endswith("music.youtube.com/"):
            return self.send(200, b'<html><script>ytcfg.set({"INNERTUBE_CLIENT_VERSION":"1.20261101.01.00","VISITOR_DATA":"CgtWaXNpdG9yMTIz"})</script></html>', "text/html")
        if u.path.startswith("/__/translate.googleapis.com/translate_a/single"):  # (v37) "translates" by tagging each line
            q = urllib.parse.parse_qs(u.query)
            text, tl = q.get("q", [""])[0], q.get("tl", ["en"])[0]
            out = "\n".join(f"[{tl}] {l}" if l.strip() else "" for l in text.split("\n"))
            return self.send(200, [[[out, text]], None, "es" if tl != "es" else "en"])
        if u.path.startswith("/__/www.youtube.com/oembed"):
            return self.send(200, {"title": "Mock Artist - Linked Song (Official Video)", "author_name": "Mock Artist - Topic", "thumbnail_url": "https://i.ytimg.com/vi/abc/hqdefault.jpg"})
        if u.path.startswith("/__/ws.audioscrobbler.com/2.0"):
            m = urllib.parse.parse_qs(u.query).get("method", [""])[0]
            im = [{"#text": "https://lastfm.freetls.fastly.net/i/u/34s/a.png"}, {"#text": "https://lastfm.freetls.fastly.net/i/u/300x300/a.png"}]
            if m == "user.getinfo": return self.send(200, {"user": {"name": "kayfm", "url": "https://www.last.fm/user/kayfm", "playcount": "123456", "artist_count": "2345", "registered": {"unixtime": "1400000000"}, "country": "United States", "image": im}})
            if m == "user.gettopartists": return self.send(200, {"topartists": {"artist": [{"name": "Chrome Angels", "playcount": "321"}, {"name": "Bad Bunny", "playcount": "120"}]}})
            if m == "user.gettopalbums": return self.send(200, {"topalbums": {"album": [{"name": "Millennium Bug", "artist": {"name": "Chrome Angels"}, "playcount": "88", "image": im}]}})
            if m == "user.getrecenttracks": return self.send(200, {"recenttracks": {"track": [{"name": "Tití Me Preguntó", "artist": {"#text": "Bad Bunny"}, "album": {"#text": "Un Verano Sin Ti"}, "image": im, "@attr": {"nowplaying": "true"}}]}})
            if m == "user.getlovedtracks": return self.send(200, {"lovedtracks": {"track": [{"name": "Loved One", "artist": {"name": "Someone"}}]}})
            return self.send(200, {"error": 3, "message": "no"})
        if u.path in ("/__/soundcloud.com/", "/__/soundcloud.com"):
            return self.send(200, b'<script crossorigin src="https://a-v2.sndcdn.com/assets/app.js"></script>', "text/html")
        if u.path.startswith("/__/a-v2.sndcdn.com/"):
            return self.send(200, b'x={client_id:"abcdefghijklmnopqrstuvwxyz012345"}', "application/javascript")
        if u.path.startswith("/__/api-v2.soundcloud.com/"):
            p = u.path[len("/__/api-v2.soundcloud.com/"):]; qs = urllib.parse.parse_qs(u.query)
            user = {"id": 77, "kind": "user", "username": "scguy", "full_name": "SC Guy", "permalink": "scguy", "permalink_url": "https://soundcloud.com/scguy", "avatar_url": "https://i1.sndcdn.com/avatars-x-large.jpg", "followers_count": 1234, "description": "makes songs"}
            tr = lambda i: {"id": 900 + i, "kind": "track", "title": f"SC Track {i}", "duration": 180000, "permalink_url": f"https://soundcloud.com/scguy/sc-track-{i}", "artwork_url": "", "user": user, "publisher_metadata": {}}
            if p.startswith("resolve"): 
                url = qs.get("url", [""])[0]
                if url.rstrip("/").count("/") == 3: return self.send(200, user)
                return self.send(200, {**tr(1)})
            if p.startswith("search/users"): return self.send(200, {"collection": [user]})
            if p.endswith("/toptracks"): return self.send(200, {"collection": [tr(i) for i in range(5)]})
            if p.endswith("/tracks"): return self.send(200, {"collection": [tr(i) for i in range(8)]})
            if p.endswith("/albums"): return self.send(200, {"collection": [{"title": "SC Album", "permalink_url": "https://soundcloud.com/scguy/sets/sc-album", "track_count": 3, "set_type": "album", "release_date": "2024-02-02"}]})
            if p.endswith("/playlists_without_albums"): return self.send(200, {"collection": [{"title": "SC Mix", "permalink_url": "https://soundcloud.com/scguy/sets/mix", "track_count": 9}]})
            return self.send(404, {"error": "no"})
        # (v38) the helper tools and Meowzter's YouTube settings, as GitHub would hand them out
        if u.path == "/__/api.github.com/repos/yt-dlp/yt-dlp/releases/latest":
            return self.send(200, {"tag_name": "2099.01.02"})
        if u.path == "/__/api.github.com/repos/denoland/deno/releases/latest":
            return self.send(200, {"tag_name": "v9.9.9"})
        if u.path.startswith("/__/github.com/yt-dlp/yt-dlp/releases/latest/download/"):
            return self.send(200, FAKE_YTDLP.replace("@SONG@", os.path.join(SP, "song.m4a")).encode(), "application/octet-stream")
        if u.path.startswith("/__/github.com/denoland/deno/releases/latest/download/"):
            import io, zipfile
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as z: z.writestr("deno", "#!/bin/sh\necho 'deno 9.9.9 (stable, release, x86_64-unknown-linux-gnu)'\n")
            return self.send(200, buf.getvalue(), "application/zip")
        if u.path == "/__/raw.githubusercontent.com/itsTwoKay/meowzter/main/data/youtube.json":
            return self.send(200, {"v": 7, "ytdlp_first": True, "ytdlp_args": []})
        if u.path.endswith("/__players"):
            return self.send(200, PLAYERS)
        if "googlevideo.com/videoplayback" in u.path:
            rng = self.headers.get("Range")
            # Android VR addresses stop working after the first piece (as YouTube does now)
            if "c=ANDROID_VR" in self.path and rng and int(rng.split("=")[1].split("-")[0]) > 600000:
                return self.send(403, b"forbidden", "text/plain")
            if not rng:
                # the old way: one long download that gets cut off part way
                self.send_response(200); self.send_header("Content-Type", "audio/mp4"); self.send_header("Content-Length", str(len(SONG))); self.end_headers()
                self.wfile.write(SONG[: len(SONG) // 3]); self.wfile.flush(); self.connection.shutdown(socket.SHUT_RDWR); return
            a, b = rng.split("=")[1].split("-"); a = int(a); b = int(b) if b else len(SONG) - 1; b = min(b, len(SONG) - 1)
            if FLAKY and random.random() < 0.25:
                if random.random() < 0.5: return self.send(503, b"busy", "text/plain")
                self.send_response(206); self.send_header("Content-Type", "audio/mp4"); self.send_header("Content-Length", str(b - a + 1)); self.send_header("Content-Range", f"bytes {a}-{b}/{len(SONG)}"); self.end_headers()
                self.wfile.write(SONG[a:a + (b - a) // 2]); self.wfile.flush()
                if random.random() < 0.15: time.sleep(30)
                self.connection.shutdown(socket.SHUT_RDWR); return
            time.sleep(0.05)
            return self.send(206, SONG[a:b + 1], "audio/mp4", {"Content-Range": f"bytes {a}-{b}/{len(SONG)}", "Accept-Ranges": "bytes"})
        return self.send(404, {"error": "no"})
# a stand-in yt-dlp: says its version, or "downloads" the test song (slowly, start first)
FAKE_YTDLP = """#!/usr/bin/env python3
import sys, time
a = sys.argv[1:]
if "--version" in a: print("2099.01.02"); sys.exit(0)
if any("fail" in x for x in a): print("ERROR: [youtube] fail: Video unavailable", file=sys.stderr); sys.exit(1)
song = open("@SONG@", "rb").read()
out = a[a.index("-o") + 1].replace("%(ext)s", "m4a")
print("m4a\t%d" % len(song), flush=True)
with open(out, "wb") as f:
    for i in range(0, len(song), 200000):
        f.write(song[i:i + 200000]); f.flush(); time.sleep(0.05)
"""
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
S(("127.0.0.1", 7799), H).serve_forever()
