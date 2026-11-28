"""Browser tests (Playwright, Chromium) against the copies run_all.sh starts. BASE_A/BASE_B override."""
import asyncio, os
from playwright.async_api import async_playwright
A = os.environ.get("BASE_A", "http://127.0.0.1:7890"); B = os.environ.get("BASE_B", "http://127.0.0.1:7891")
fails, errs = [], []
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + (f"  ({info})" if info and not ok else ""))
    if not ok: fails.append(name)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        async def page(base):
            pg = await (await b.new_context(viewport={"width": 1440, "height": 900})).new_page()
            pg.on("pageerror", lambda e: errs.append(f"{base} {e} {(e.stack or '')[:300]}"))
            await pg.goto(base + "/"); await pg.wait_for_function("window.cdshelf && cdshelf.S.albums.length > 0", timeout=60000)
            return pg
        pa = await page(A)
        # Ctrl+K
        await pa.keyboard.press("Control+k"); await pa.wait_for_timeout(200)
        check("palette opens", await pa.evaluate("!!document.querySelector('.pal-in')"))
        await pa.keyboard.type("millen"); await pa.wait_for_timeout(200)
        first = await pa.evaluate("document.querySelector('.pal-row.on .pal-k')?.textContent")
        check("palette finds the album", first == "Album", first)
        await pa.keyboard.press("Enter"); await pa.wait_for_timeout(1500)
        check("palette opens it", await pa.evaluate("cdshelf.Stage.open"))
        await pa.keyboard.press("Escape"); await pa.wait_for_timeout(500)
        # new views
        for kind, needle in (("year", "Your"), ("tidy", "Tidy up"), ("releases", "New releases")):
            await pa.evaluate(f"document.querySelector('[data-src={kind}]').click()"); await pa.wait_for_timeout(2500)
            txt = await pa.evaluate("document.querySelector('#main').textContent")
            check(f"{kind} view", needle in txt, txt[:80])
        await pa.evaluate("document.querySelector('[data-src=year]').click()"); await pa.wait_for_timeout(2000)
        check("year in review counts plays", await pa.evaluate("+(document.querySelectorAll('.yr-big b')[1]?.textContent || 0) > 0"))
        # smart shuffle keeps every song
        ok = await pa.evaluate("(() => { const ids = Object.keys(cdshelf.S.tracks).slice(0, 12); const o = cdshelf.SmartShuffle.order(ids.slice()); return o.length === ids.length && new Set(o).size === ids.length; })()")
        check("smart shuffle is a permutation", ok)
        # (v29) Tidy up, album by album: starts, and → goes to the next album
        await pa.evaluate("document.querySelector('[data-src=tidy]').click()"); await pa.wait_for_timeout(1500)
        if await pa.evaluate("!!document.querySelector('[data-tidy=walk]')"):
            await pa.evaluate("document.querySelector('[data-tidy=walk]').click()"); await pa.wait_for_timeout(500)
            c1 = await pa.evaluate("document.querySelector('.tw-count')?.textContent")
            await pa.keyboard.press("ArrowRight"); await pa.wait_for_timeout(400)
            c2 = await pa.evaluate("document.querySelector('.tw-count')?.textContent")
            check("tidy: album by album steps", bool(c1) and c1 != c2 or (c1 or '').endswith('of 1'), (c1, c2))
            await pa.evaluate("document.querySelector('[data-tw=done]')?.click()")
        # (v29) a missing cover is the record picture; the queue has a shuffle button
        check("missing cover is the record", await pa.evaluate("cdshelf.knownColor({ id: 'x', has_art: false }).bs === 0"))
        check("queue shuffle button", await pa.evaluate("!!document.querySelector('#qShuffle')"))
        # (v29) the crate zooms out and back
        await pa.evaluate("cdshelf.Tabs.switch(0)"); await pa.wait_for_timeout(500)
        await pa.evaluate("document.querySelector('.view-title [data-view=crate]').click()"); await pa.wait_for_timeout(1500)
        if await pa.evaluate("!!document.querySelector('[data-cz]')"):
            await pa.evaluate("document.querySelector('[data-cz=\"-1\"]').click()"); await pa.wait_for_timeout(300)
            check("crate zoom", (await pa.evaluate("document.querySelector('#cz-v').textContent")) != "100%")
            await pa.evaluate("document.querySelector('[data-cz=\"1\"]').click()")
        else: check("crate zoom", False, "no zoom buttons")
        # (v35) the Meowzter name opens the app menu; Ctrl+, opens settings; no gear button
        await pa.evaluate("cdshelf.Stage.open && cdshelf.Stage.hide()"); await pa.wait_for_timeout(300)
        await pa.click("#appMenu"); await pa.wait_for_timeout(250)
        labels = await pa.evaluate("[...document.querySelectorAll('.menu.app-menu > button .ml')].map(e => e.textContent)")
        check("app menu", labels == ["File", "Edit", "View", "Controls", "Tools", "Friends", "Help"], labels)
        await pa.keyboard.press("Escape"); await pa.wait_for_timeout(200)
        check("no gear button", await pa.evaluate("!document.querySelector('#settingsBtn')"))
        await pa.keyboard.press("Control+Comma"); await pa.wait_for_timeout(600)
        check("Ctrl+, opens settings", await pa.evaluate("!!document.querySelector('#setWrap')"))
        await pa.keyboard.press("Escape"); await pa.wait_for_timeout(300)
        # settings sections
        await pa.evaluate("cdshelf.Settings.open('remote')"); await pa.wait_for_timeout(1200)
        check("settings: crossfade", await pa.evaluate("!!document.querySelector('#xfSet')"))
        check("settings: scrobbling", await pa.evaluate("!!document.querySelector('#scrBox .set-grid')"))
        check("settings: about", await pa.evaluate("/Meowzter/.test(document.querySelector('#updBox')?.textContent || '')"))
        await pa.evaluate("document.querySelector('[data-rmshow]').click()"); await pa.wait_for_timeout(1200)
        check("phone remote QR", await pa.evaluate("!!document.querySelector('.rm-qr svg')"))
        url = await pa.evaluate("document.querySelector('.rm-url')?.textContent || ''")
        await pa.keyboard.press("Escape")
        if url:
            ph = await (await b.new_context(viewport={"width": 390, "height": 800})).new_page()
            await ph.goto(url.replace(url.split('/')[2].split(':')[0], '127.0.0.1')); await ph.wait_for_timeout(1500)
            check("phone remote page", await ph.evaluate("!!document.querySelector('#pp')"))
            await pa.evaluate("cdshelf.P.playList(cdshelf.S.albums[0].tracks, 0)"); await pa.wait_for_timeout(2500)
            await ph.click("#pp"); await pa.wait_for_function("cdshelf.P.audio.paused", timeout=8000)
            check("phone pauses the player", await pa.evaluate("cdshelf.P.audio.paused"))
        # friend: taste match
        fid = await pa.evaluate("cdshelf.Buddies.st?.friends?.[0]?.id")
        if fid:
            await pa.evaluate(f"cdshelf.Buddies.openProfile('{fid}')"); await pa.wait_for_function("!!document.querySelector('.taste-pct, #frBody .sr-none')", timeout=30000)
            check("taste match on profile", await pa.evaluate("!!document.querySelector('.taste-pct')"))
        # (v30) versions of a song aren't the same song; Tidy compares against the tracklist; delete and replace
        dup = await pa.evaluate("""(() => { const T = cdshelf.Tidy, mk = (t, l) => ({ title: t, duration: l });
          const w = (t) => cdshelf.Repair.key ? cdshelf.Repair.key(mk(t, 200)) : t;
          return [w('Me Gusta') !== w('Me Gusta (Version Salsa)'), w('Song') === w('Song (Remastered 2011)'), w('Song') !== w('Song (Live)')]; })()""")
        check("song versions aren't duplicates", all(dup), dup)
        cmp = await pa.evaluate("""(() => { const S = cdshelf.S, a = S.albums.find((x) => x.tracks.length >= 3); if (!a) return null;
          const ts = a.tracks.map((id) => S.tracks[id]); const rel = ts.map((t, i) => ({ title: t.title, no: i + 1 })).concat([{ title: 'Not Here At All', no: ts.length + 1 }]);
          return cdshelf.compareTracks(a, rel).map((r) => r.st); })()""")
        check("tidy compares with the tracklist", cmp and cmp.count("miss") == 1 and cmp.count("ok") >= 3, cmp)
        await pa.evaluate("cdshelf.Tabs.switch(0)"); await pa.wait_for_timeout(400)
        await pa.evaluate("cdshelf.Replace.open(cdshelf.S.albums[0])"); await pa.wait_for_timeout(800)
        check("delete and replace dialog", await pa.evaluate("!!document.querySelector('.rp')"))
        await pa.keyboard.press("Escape"); await pa.wait_for_timeout(300)
        check("no page errors", not errs, errs[:3])
        await b.close()
asyncio.run(main())
print("FAILED:", fails) if fails else print("ui: all passed")
raise SystemExit(1 if fails else 0)
