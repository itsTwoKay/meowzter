# The Meowzter guide

Everything Meowzter does, in detail. (The short version is the [README](../README.md); what changed in each version is in [CHANGELOG.md](CHANGELOG.md).)

Music player for your local library. Desktop app or browser; Rust server, HTML/CSS/JS interface
(WebView2 on Windows).

The program's files still use the internal name `cdshelf` (binaries, the data folder `CDShelf`,
settings keys), so existing libraries, settings and friends carry over.

## Run it

**Windows, the easy way:** download `meowzter-setup-windows-x64.exe` from the
[latest release](https://github.com/itsTwoKay/meowzter/releases/latest) and run it. Setup asks
whether to install just for you (no admin rights, in your own Programs folder) or for everyone on
the PC, where to put it, the Start menu folder, and whether to add a desktop shortcut, a
"Meowzter in your browser" shortcut, open Meowzter when you sign in, and (for everyone) a firewall
rule so friends can connect. Uninstall from Settings → Apps; it asks whether to keep your settings
and library database (your music is never touched). Updates from inside the app run the new setup
quietly with the same choices and reopen Meowzter. `cdshelf-windows-x64.zip` is the same app as a
portable folder. Windows may warn that the setup program is from an unknown publisher (it isn't
code-signed): *More info* → *Run anyway*.

**From the source:** you need Rust (https://rustup.rs — on Windows also accept the Visual Studio
C++ build tools it offers). Windows 10 and 11 already have WebView2.

**Windows:** double-click `scripts\run-windows.bat`. The first time it builds
`dist\Meowzter.exe` (several minutes), adds **Meowzter** to your Start menu
(right-click it there to pin it to the taskbar) and opens it. After that it opens
straight away. Use `scripts\rebuild-windows.bat` after changing or updating the code.
**macOS / Linux:** `scripts/run.sh` (desktop app) or `scripts/run.sh --browser`.
**In a browser instead:** `scripts\run-in-browser-windows.bat`, or
`cargo run --release --bin cdshelf -- "D:\Music"` (opens `http://127.0.0.1:7777`).

With no folder argument it uses your system Music folder; add or change
folders any time under Settings. Browser options: `--port 8000`, `--no-open`.

**Full screen:** F11 (or F, or the ⛶ button at the right of the player bar).
The desktop app remembers its window size and position.

## What's in it

**New in 0.38.**
- **Helper tools**: Settings → Downloads → Helper tools lists yt-dlp, Deno and ffmpeg with their versions; *Update* gets the newest (yt-dlp updates itself daily unless you turn that off; *Daily* builds get YouTube fixes first). *Check now* fetches Meowzter's YouTube settings, which it also does by itself every few hours.
- **Unplugged drives**: albums and songs on a drive that isn't there keep their covers and show a small file mark; they stream when played (a green cloud while they do).
- **Practice**: `P` (or Meowzter menu → Controls → Practice) opens speed and loop. `[` loop start, `]` loop end, `\` no loop, `<` slower, `>` faster. Drag the A and B marks on the seek bar to adjust.
- **Autoplay**: Settings → Playback → *When the queue runs out, keep playing music like it*.
- **Rediscover**: under Smart lists.

**New in 0.39.**
- **The website on its own**: open the website and press *Listen*. With no account (or with your computer off) it plays music from the device you're on: *Choose a folder*, *Choose songs*, or drop them on the page. Nothing is uploaded; Meowzter reads the tags, covers and lyrics in the browser and keeps your ratings, plays and playlists there. In Chrome and Edge a chosen folder is read where it is (after a visit away, one press of *Allow reading…* lets the browser read it again); other browsers keep a copy. Settings → *Your music in this browser* adds, looks again and removes. Signed in, the devices menu → *Music from* switches between your computer and *This browser*.
- **A home server**: to keep your library playing with your own computer off, run Meowzter with no window on an always-on machine at home. On the website: Account → *Home server* → *Get a code*. On a Linux machine or a Raspberry Pi (64-bit), or a Mac, paste the line it shows (`curl -fsSL …/install.sh | sh -s -- CODE`): it downloads Meowzter, signs it in and starts it with the machine. On Windows, with Meowzter installed: `cdshelf.exe --server --link CODE --install-service`. Its music folder is `~/Music` unless you name another (`cdshelf --server /mnt/music …`); change them from the website (Settings → Music folders, while playing from it). It updates itself when nothing has played for half an hour. `cdshelf --uninstall-service` stops it starting with the machine. A laptop used this way needs its sleep turned off.
- **The phone remote**: three screens along the bottom. *Playing* (the whole cover, shuffle, repeat, love, seek, volume and what's next), *Queue* (tap a song to jump to it, ⋯ for *Play next* and *Remove*, drag the lines on the right to reorder) and *Library* (your albums, sorted by date added, artist, album or year; open one to play it, shuffle it or add it to the queue), plus *Search*.
- **When songs won't play**: after three songs in a row that can't be played, Meowzter stops and says why, with *Helper tools* and *Try again*. Settings → Downloads → *Helper tools* → *Test playback from YouTube* shows which step fails.

**New in 0.37.**
- **Translate lyrics**: *Translate* under the lyrics puts each line's meaning beneath it; the language beside it picks which (and a second one for songs already in yours). *Original only* takes it away.
- **Library radio**: right-click a song or an album → *Library radio*, or the player bar's radio button. It keeps going from your own music (that artist and ones like them), never the same artist twice in a row; playing anything else stops it.
- **Fades**: pause, play and skip fade instead of cutting (Settings → Playback → *Fade in and out when pausing and skipping*).
- **Share your year**: Year in review → *Share your year…* makes a phone-sized picture to save, copy or share.
- **On your phone**: open the website on your phone, sign in, *Listen*, then *Install* (Android) or Share → *Add to Home Screen* (iPhone). It opens full screen from its icon; the lock screen shows the song, its progress and the controls.
- **Keep on this device** (the browser version): right-click (or press and hold) an album. It plays from the phone with no connection; when your computer can't be reached, *Play what's on this device* opens the app with just those. Settings → *On this device* lists them and the room they take.
- **Shared playlists, together**: changes friends make show within a couple of seconds (new songs light up), the line under the buttons says who else has it open and who changed it last, and anyone in it can right-click a song → *Remove from this playlist*.

**The Meowzter menu.** Click the name at the top left for File, Edit, View, Controls, Tools, Friends and Help — every command with its shortcut. Settings are there too (Ctrl+,).

**The library**
- Tabs, like MusicBee: each tab keeps its own view, list, search, sort, grouping and scroll position, with back/forward history. **Music, Tags and Search stay at the left**, pinned in place; every other tab goes to their right, and a new one always opens at the far right (drag tabs to reorder them among themselves). Tabs share the strip and get narrower as there are more of them, like Brave; while you close them one after another they keep their width, so the next × slides under your mouse, and they spread out again once the mouse leaves the strip. The pinned tabs sit in a box of their own, so tabs scrolling past never show through them. When the strip is full it scrolls sideways — use the wheel over any tab — and the + stays in reach at its end. Artists, playlists, radios, friends and shared playlists always open in a tab of their own (or the one already showing them) — Music is never replaced. `+` (or Ctrl+T) opens another. Double-click a tab to rename it; middle-click or Ctrl+W closes it.
- Albums view: every album's cover in a grid, with the album and artist under it.
- The header (title, view, sort, group) stays pinned as you scroll. Each wheel notch moves exactly one row of albums, and the grid is sized so whole rows always fill the screen — no CD cut in half at the bottom. Settings → Scrolling sets how much wheel travel a step takes (seven notches, gentle to quick).
- **Smooth with any size of library**: the grid only builds the rows near the screen (a few dozen covers, whether you have 50 albums or 10,000) and scrolls natively, on the graphics card — it stays smooth even while the app is busy, and rows you scroll back to are still there, already drawn.
- **Select several albums**: Ctrl+click adds or removes one, Shift+click takes everything between it and the last one you picked, Ctrl+A takes them all, Esc lets go. Picked albums get a blue frame. Right-click the selection to play, shuffle or queue them all, add them to a playlist, edit their tags together, copy their paths or delete them; drag them into the queue or onto a playlist.
- Crate view: rows of real 3D cases on a mirror floor, A–Z by default (one row per letter; decades or genres when sorted by year or genre). Scroll over the CDs to flip through a row's albums; scroll in the bands above and below the row to move between rows. Albums fade out towards the left so the A–Z rail always stays readable. Click any album to open it (one off to the side glides to the middle first). Drag, arrow keys (↑/↓ rows, ←/→ albums), the letter rail or the slider work too. The album name sits large above the front case, and the A–Z rail runs down the left: letters swell around your pointer, the one under it pops out in a bubble, press-and-drag scrubs through rows, and every row change ripples down the rail. Reflections are a true mirror image, so they move with every case. Click the front case to open it.
- Songs view: a fast sortable table, multi-select, drag songs into the queue or onto playlists.
- Sort by artist, title, newest/oldest, recently added, recently played, most played, top rated, genre, length, rainbow (by cover colour) or shuffled. Group by artist letter, genre, decade, format or month added.
- **Album size**: *Columns − n +* and *Rows − n +* next to the sort menu set how many albums go across and down. The numbers stay put: opening the queue, resizing the window or moving the sidebar scales the albums to fit instead of dropping a column. Ctrl + and Ctrl − (or Ctrl + mouse wheel) change both together; Ctrl 0 goes back to a size that suits the window.
- **Rearrange the tabs**: drag any tab — Tags and Search too — along the top bar; the order is remembered.
- **Playlists in the sidebar**: drag them into any order, right-click a section's heading to sort it (your order, name, recently added, most songs, recently played), pin the ones you want on top (pins ignore sorting), and give any playlist an icon or a picture of your own (for your own Spotify playlists the picture is sent to Spotify too). Spotify's *Liked Songs* is there with a heart. Drag songs onto a Spotify playlist to add them there. The sections themselves (Library, Smart lists, Playlists, Friends, Spotify playlists, Streaming playlists) can be dragged by their headings into any order, the arrow beside a heading folds it away, and the entries of Library and Smart lists can be dragged into the order you like.
- **The search box filters a playlist where it is** — Spotify, streaming, shared and radio playlists hide the rows that don't match as you type, without redrawing the page.
- Songs in imported playlists that came without a picture (a pasted list, a CSV) get one from YouTube Music, saved with the playlist. Big covers — album headers, the open album, full-screen lyrics — ask the service for its largest picture, so they're sharp.
- **Drag songs up and down any list to reorder it** — your playlists, radios, streaming and Spotify playlists, Liked Songs and shared playlists. A line shows where it lands. Spotify's own order isn't changed: yours is kept here, on top of theirs.
- Pages open at once with grey shapes where pictures and names will be, and each part fades in the moment it arrives.
- **Hide an album** from its menu; Settings → Library lists hidden albums to show again. **Delete** asks whether to remove it from the library or delete it from your computer (Recycle Bin), and works on a selection of albums or songs too. Every question is asked in the app's own dialogs.
- **Picks up where you left off**: each tab remembers its scroll position in the grid and the crate (per sort, too), and the app reopens on the tab, view and search you left.
- Clicking **Meowzter** at the top left goes back to the top of the view (in a playlist: back to your albums). The little visualizer in the player bar opens the equalizer.
- Pop-ups, the queue and the visualizer close when you click elsewhere. Covers you pick for an album show everywhere at once.
- **Resizable columns**: drag the edge of the queue or the library sidebar.
- **Drives that aren't plugged in** (an SD card, a USB drive): their albums stay in the library, see-through with a yellow edge, and play again the moment the drive is back — without reading every file again.
- **Missing covers** show a plain record (grey disc on black), everywhere.
- **Crate zoom**: *Zoom − +* in the crate's header pulls the view back for more albums across and the rows before the one you're on. Sorted by genre or year, the rail on the left lists whole genre names and decades, one entry per genre whatever its spelling, and scrolls when the list is long.
- Sorted by genre, each album shows its genre after its year.
- Changing the album size (*Columns*, *Rows*, Ctrl + wheel) glides the albums to their new size and place.
- **Colours**: a new album's colours arrive in two parts — most of the way at once, then a slow settle.

**Album art: flat covers or 3D jewel cases**
- By default every album is its flat cover with a soft shadow — in the grid, in the crate (a mirrored cover-flow row) and when you open one (click the cover and the CD slides out of the sleeve).
- Settings → Appearance → *Album art* switches everything to 3D jewel cases instead (below).

**The jewel case** (optional; WebGL, built on three.js)
- Click a CD and its case lifts out of the grid; close it and it flies back into its slot. Motion is spring-driven — quick, with a little bounce.
- Clear, glassy plastic with RGB-split chromatic edges, a soft glow in the album's colour behind it, a band of light that slides across the lid as it turns, glitter, and star glints when the case tilts just right.
- **Booklets:** decorate the inside of the case. Album menu → *Add booklet…* takes a picture for the page inside the lid and one for the tray card under the disc (choose, paste, drop or a URL). Scans in the album folder named *booklet*, *inside*, *inlay*, *tray* or *back* (or in a Scans/Artwork subfolder) are used automatically.
- The open CD sits on its own cover, melted into a soft MusicBee-style blur of its colours (true to the art, no colour boost), with a gentle vignette and film grain.
- Tap to swing the lid open; drag to spin it. The disc spins slowly while that album plays. ↑ / ↓ turns the case over to the silver side; ← / → swaps to the neighbouring CD.

**Looks**
- Modern and quiet, like iTunes and Apple Music: one plain surface (white, or near-black in the dark theme), Inter type (bundled, so it looks the same on every computer), light grey chrome, big bold titles, and the covers doing the talking. Square corners throughout — scrollbars, sliders and checkboxes included. The sun/moon button in the top bar switches light and dark; Settings → Appearance → *Theme* can also follow the system.
- Opening an album: everything is built and the cover decoded first, then the cover, backdrop and details fade in together in one frame — the grid's small cover shows at once and the sharp one (1400 px, made once and kept) takes its place the moment it's ready. Hovering an album gets it ready before you click. Closing fades it out and the library fades back in. (Settings → Appearance → 3D jewel cases brings the 3D case back.)
- The whole app takes its colours from the album that's playing — or the one you've opened: in the dark theme the surfaces take a deep tone of the cover's main colour, in the light theme a faint wash of it, and the buttons, bars and the playing song take its most vivid colour. Every colour glides to the next album's in about a second, eased at both ends and blended through a perceptual colour space (OKLab), so a red turning blue passes through neither grey nor mud, and all the colours move together in one step per frame. It starts the moment you open or close an album — open and close quickly and each change simply takes over from where the last one is, mid-way. Only the big surfaces and coloured parts animate (nothing recalculates the whole page each frame), so it doesn't stutter. Colours for covers you haven't opened yet are worked out while the app is idle, so any album tints at once. Every text colour is checked against WCAG contrast and nudged until it passes. Grey and black-and-white covers keep the plain look. Settings → Appearance turns it off.
- Motion everywhere is plain and calm: menus and dialogs fade, nothing pops, squashes or overshoots. Square corners everywhere — scrollbars, sliders and checkboxes included — and a slim top bar.
- Lyrics use the app's own type at one weight, scroll as one smooth block, and the line being sung gets a soft, steady glow (no flicker as the words fill in); the open album's backdrop is darkened under the text so it reads on light covers too.
- The open album reads *Artist - Year - 12 tracks* over a big title, with *01 .* track numbers.
- **Separate windows** (Auto-Tagger, artwork, tag editor, lyrics, queue) are ordinary windows with the system's own title bar — light or dark to match the app — square-cornered on Windows 11 like the main window. If one can't be opened, the tool opens inside the main window instead (the reason goes in `desktop.log` in the data folder).
- One seamless surface, like Spotify: the player bar sits flush with no gaps or seams, and stays on screen over everything — the open CD, lyrics, Settings and the tag editor.
- **Your own layout**: right-click the player bar (or Settings → Appearance → *Edit layout…*) to put the player bar at the top, bottom, left or right, and the queue on the left or right. *Edit layout…* shows the places as drop zones — drag the player bar or the queue to one. *Reset layout* puts everything back.
- Pop-ups are always readable: notices are dark text on light (or light on dark) whatever the album colours are.
- **No waiting at start**: the desktop window appears once the library is drawn — fonts in, library loaded, the covers on screen decoded — so there's no blank or half-drawn window. In the background Meowzter makes the grid-sized copy of every cover ahead of time, so scrolling never waits on decoding a big scan.
- Built to stay smooth: animations run on the GPU compositor (no blurs or blend modes recomputed every frame), the album grid keeps only the rows near the screen, the 3D cases draw at full rate only while they move (and drop resolution a notch on GPUs that can't keep up), shaders are compiled ahead of the first open, and 3D grid pictures are rendered in a background worker.

**Right-click an album** for a MusicBee-style menu: Play Now (Alt+Enter), Queue Next (Ctrl+Shift+Enter), Queue Last (Ctrl+Enter), Play More ▸, Edit (Shift+Enter), Paste Artwork (the picture on your clipboard becomes the cover), Search for Image Online…, Include in Playlist ▸, Send To ▸ (folder, queue, clipboard), Delete… (Del — moves the files to the Recycle Bin, after asking), Auto-Tag by Album (Ctrl+Shift+T), Auto-Tag by Track ▸, Search ▸ (cover images, Google, Discogs, MusicBrainz, Wikipedia, YouTube, Genius) and Additional Tagging & Reporting Tools ▸. The shortcuts work on the open album or a focused tile. The browser's own right-click menu (Save image as, Copy image…) never appears.

**Songs with covers.** The Songs list shows each song's album cover beside its title and artist; *List* switches back to plain, dense rows.

**Queue**
- The queue is a column on the left that looks just like the library column beside it. The button at the top left (or Q) shows or hides it.
- Drag songs, whole albums or tracklist rows into it from anywhere; the songs below the pointer slide apart to show exactly where the drop will land. Drag inside the panel to reorder.
- **In an open album**: Ctrl+click picks songs one by one, Shift+click picks a run of them, Ctrl+A picks them all, Esc lets go (a plain click still plays). Drag the picked songs out and the queue slides out over the album, ready for the drop. Right-click them to play, queue, add to a playlist, edit their tags, send them to the Tags tab or the Auto-Tagger, or copy them.
- When it's hidden, hover the far-left edge of the window (or drag a song there) and it slides out over the page; it tucks itself away again after the drop or when you move off.
- Moving bars mark the playing song in the tracklist, songs table, queue, grid and crate.
- The shuffle button in the queue's header shuffles what's still to come; the song playing carries on.
- **Its own window** (the ↗ in its header): every song shows, streamed ones too, with covers, in the same colours as the main window, following them as they change.

**Playing**
- **Gapless playback**: songs on an album run straight into each other. The next song is loaded on a second player ahead of time and started on the audio clock, with a 20 ms cross-fade to hide the seam. Settings → Playback; *Trim the silence at the start of MP3s* also skips the encoder's silent lead-in (measured once per file).
- Play next, add to queue, shuffle, repeat all/one. Turning shuffle on mid-album keeps the song playing and shuffles only the songs still to come; turning it off puts them back in order.
- Volume follows your ears like Spotify's: the bottom of the slider is genuinely quiet (scroll over it to nudge).
- 10-band equalizer with preamp and presets (saved between sessions).
- A small spectrum beside the song in the player bar (click it for the equalizer). Long titles and artists scroll slowly when they don't fit. Right-click the song there for everything you'd get on its row (play next, queue, radio, go to the artist or album, download the song or its album).
- The desktop app draws its own window frame: minimise, maximise and close sit at the right end of the top bar, like Spotify's; drag the bar to move the window, double-click it to maximise, pull any edge to resize (macOS keeps its own traffic lights).
- Lyrics, like Spotify's: the lyrics button (or L) opens them full-view over the song's blurred cover; right-click the lyrics for *Full-screen lyrics*, *Embed lyrics in this file*, *Embed lyrics in every song of the album* (fetched and written in the background), and the text size; **Ctrl + mouse wheel** over the lyrics makes the text bigger or smaller, and the size is kept for every song; the open CD's own Lyrics button shows them beside the case. Each word fills in as it's sung; when the next line comes, the whole block scrolls up fluidly, each line on its own spring a beat behind the one above. When lyrics were found online and the file has none, **Save to file** writes them into the song. Settings → Lyrics picks the animation (word sweep, glow, or whole-line fade), alignment, size and whether other lines are softened. Click a line to jump there; click anywhere else to close them, and the bar at the top steps away while the mouse rests. Behind the words, the blurred cover breathes with the song: a few large, soft glows in the cover's own colours drift slowly and swell on the loud parts, lifting the cover under them; quiet passages barely move, a breakdown cools and settles, the last bars dim, and nothing new appears while it's paused. A streamed song gets its lyrics too, and a song with no lyrics at all gets the same light on its own, stronger — the screen is the visualizer. When the mouse rests, the bar at the top and the player bar both step away. Synced lyrics come first — from your file (word-timed LRC is used when present), then LRCLIB, then NetEase — with plain lyrics as the fallback. Results are cached; "Search again" re-checks.
- **Even out loudness** (Settings → Playback): *By album* plays every album at the same loudness (keeping the quiet songs on an album quieter than the loud ones), *By song* evens out every song. ReplayGain tags are used where the files have them; everything else is measured once in the background. Streamed songs are evened out too, from the loudness YouTube measured for them. Each album's menu can turn it on or off for that album alone.
- **Crossfade** (Settings → Playback): 0–12 seconds between songs. Neighbouring songs on the same album still run straight into each other, so live albums and DJ mixes don't dip.
- **Smart shuffle** (Settings → Playback, on unless you pick *Plain*): songs you rate higher come up a little more, ones you've never played get a nudge, ones you keep skipping less, and the same artist doesn't play twice in a row.
- **Phone remote** (Settings → Phone remote → *Show the code*): scan the code with a phone on the same Wi-Fi and it becomes a remote: what's playing with every control, the queue, your library and search. Nothing to install (it can go on the home screen). It uses its own port (47816), which answers only with the key in the code; *New code* unpairs every phone. (Windows asks once whether to let Meowzter use the network.)
- **The lyrics scroll freely**: scroll (or swipe) through them while the song carries on; **Sync lyrics** brings them back to the line being sung.
- **Shuffle** on the playlist, radio or album that's already playing shuffles what's queued and keeps the song going (it only starts afresh for another list).
- **Recent searches** (on the Search tab): right-click one to forget it, or *Clear* to forget them all.
- **The queue** opens as a column beside the page (it only slides out over the page while you drag songs to the left edge with it closed). Ctrl-click and Shift-click pick several songs; Delete (or right-click → *Remove*) takes them out.
- **Ctrl+K** jumps anywhere: type part of an album, artist, song, playlist or friend's name — or an action (*Year in review*, *Start a listening party*, *Rescan*, *Light / dark*…) — and press Enter.
- **The music folders are watched**: files added, removed or renamed in them (copied in, or a download finishing) are picked up a few seconds later, without a rescan.
- **New releases** (sidebar): albums, EPs and singles from the last three months by the artists in your library, checked once a day; a few go into History when they first turn up. Open one to stream it or download it.
- **Year in review** (sidebar): minutes listened, plays, days with music and your longest streak, top songs, artists and albums, minutes by month and the hours you listen — for any year, or all time. Every song played past half-way (or four minutes) counts, streamed or not.
- **Tidy up** (sidebar): *Songs you have twice* — the same recording anywhere in your library (on different albums too), with the best copy picked to keep; *Better copies* — albums only here as MP3s under 256 kbps, each with *Find FLAC*; *Songs without proper tags* — **Identify by sound** recognises them from the audio itself (Chromaprint and AcoustID, which asks for a free key at acoustid.org/new-application) and writes the title, artist and album in. *Identify by sound…* is also in every song's tag menu.
- **Scrobbling** (Settings → Scrobbling): Last.fm (with the API key and its shared secret; you approve Meowzter on Last.fm once) and ListenBrainz (your user token). Plays made offline are sent when you're back.
- **Updates** (Settings → About & updates): builds made by GitHub (see *Tests and builds*) check once a day and update themselves with one button; the new version starts next time.
- Ratings (1–5 stars), play counts, skip counts, last played.
- Smart lists: recently added, most played, top rated, recently played, never played.
- Playlists: create, rename, delete, drag songs in, export `.m3u8`.
- Sleep timer (minutes, end of song, end of album).
- Media keys and OS now-playing controls; remembers your queue and position.

**Tag editor** (its own tab, laid out like Mp3tag)
- The **Tags** tab at the end of the tab strip (or Ctrl+E) shows every song in the library as a list of files; *Edit tags* on an album or songs opens it with just those. Fields for the selected files are down the left — title, artist, album, year, track, genre, comment, directory, album artist, composer, disc, and more — with the cover and its type, size and dimensions underneath. Where the files differ a field says *< keep >*: leave it and each keeps its own value, type to set them all; the ▾ button offers *< keep >*, *< blank >* and the values in use.
- The file list: sort by any column, drag column edges to resize, click / Shift / Ctrl / Ctrl+A to select, ↑ ↓ to move, double-click or F2 to edit a cell in place. Changed values show in amber until saved. A filter box and a status line (selected / total files, length, size) sit at the bottom.
- Toolbar: Save (Ctrl+S), Undo, Auto-number, Case, Replace (with regex), Filename → Tag (`%track% - %title%`…), Paste list, Copy tags / Paste tags.
- Artwork: right-click the cover (or drop / paste an image) to add, replace or remove it for the selection.
- **Album Auto-Tagger** opens in its own window, like MusicBee's: search MusicBrainz, iTunes and Deezer, pick a release, check how its tracks pair with your files (times are compared), then Apply. **Everything in it can be edited by hand**, with or without a release: each field (album artist, album, year, genre, composer, publisher, disc) has a tick for *write this* — typing in a box ticks it — and every song's number, artist and title can be typed over. The cover is chosen on its own: *Keep* the one you have, take one *Found* online (‹ › steps through every cover the results have, with its pixel size), or use a *File…* (or drop / paste an image). So a good set of tags with a blurry cover — or a sharp cover with wrong tags — is one Apply.
- **Find artwork** opens in its own window too: every cover the three sources have, at full size, labelled with its pixel size, biggest first.
- **Saving happens in the background**: the files are written one by one while you carry on. A spinning tag button in the top bar shows how many are left; click it for the list. Quitting the desktop app mid-save asks first — if you quit anyway, the window closes, the song being written is finished, then the app exits.
- Covers are embedded in the files and/or saved as `cover.jpg` in the album folder. Settings → **Find missing covers** looks up every album without art and lets you approve the matches in one go.
- Works with MP3, FLAC, M4A/AAC, OGG, Opus, WAV, AIFF, WavPack, APE and Musepack.

**Separate windows**
- The tag editor, Album Auto-Tagger, artwork finder, lyrics and the queue can each have a window of their own — real windows in the desktop app, so you can put them on another monitor; they reopen where you left them. Use the ⧉ button in the tag editor, the queue column or the lyrics view, or right-click the lyrics / queue buttons in the player bar. The lyrics and queue windows have a small player bar of their own and stay in step with the main window.

## Spotify and Soulseek

**Your Spotify library alongside yours.** Settings → Spotify imports the albums saved in your Spotify library. They sit in the library beside your own albums with a badge over the cover and a soft green glow, and there's a *Spotify* entry in the sidebar to see just them. An album you also have as files only shows once (your copy). Opening one shows its tracks and an *Open in Spotify* button; they don't play inside Meowzter. *Update now* re-imports. Your Spotify playlists get their own list in the sidebar (*Spotify playlists*): each opens with its cover and songs, every row with its album art. Songs you also have as files play right there (the *Play* button plays those, in playlist order); the rest are greyed and open in Spotify. Spotify only lets apps read the songs of playlists you made or collaborate on; others show a note and still open in Spotify. If you connected before playlists were added, Settings → Spotify asks you to *Connect again* once.

Setting it up, once:
1. Sign in at developer.spotify.com/dashboard and create an app (any name, tick *Web API*).
2. Add the Redirect URI shown in Settings: `http://127.0.0.1:7790/api/spotify/callback` (the port is whichever Meowzter is using).
3. Paste the app's Client ID into Settings and click *Connect Spotify*. You sign in on Spotify's own page in your browser; Meowzter only asks to read your library.

Spotify's rules since February 2026: the app's owner needs Premium, and up to 5 accounts can use an app (add them under *User Management*). Meowzter doesn't include Spotify's logo; to show it on the badge, download the icon from Spotify's design guidelines and pick it under Settings → Spotify → Badge.

**Soulseek.** The *Soulseek* chip in the Search tab searches the Soulseek network and downloads from it. Setting it up is one step: the tab suggests a name and a password (a name nobody uses yet makes a new Soulseek account by itself — or type your own), you click *Start Soulseek*, and that's it. Behind the scenes Meowzter downloads the Soulseek engine — [slskd](https://github.com/slskd/slskd), a well-tested Soulseek client, about 55 MB, once — writes its settings, and runs it hidden in the background while Meowzter is open. It shares your music folders (Soulseek expects that; untick it if you'd rather not), saves downloads to a *Soulseek Downloads* folder inside your music so finished albums appear in the library, restarts the engine if it ever stops, and closes it with the app (on Windows the system guarantees that even if Meowzter crashes). The first time it runs, Windows may ask whether to let it through the firewall — allow it so other people can connect to you. Settings → Soulseek changes the name or password, sharing, restarts or turns it off; *Advanced* points Meowzter at an slskd you run yourself instead.

Results arrive live: Soulseek's engine only hands over a search's results once that search ends, so Meowzter sends each search as three at once with growing limits — the first ends after a dozen answers (a second or two), the next after sixty, the last takes everything — and merges them as each lands. The first albums show up almost at once and the rest fill in. Each shared folder shows as an album: the cover (looked up on Deezer/iTunes, since Soulseek can't show a folder's pictures), album and artist read from the folder names, the user sharing it (green dot = a free upload slot, so it starts right away), and its format and bitrate (FLAC 24/96, MP3 320, …). Filter by format and quality, show only free slots, sort by best match, quality, speed, track count or size. Click a folder to see its files, untick any you don't want, and *Download album* — or *Download to…* any folder on your computer. On Windows that's the normal Explorer folder dialog, opening in the folder you used last; pick a different one and that becomes where it opens next time (elsewhere, a folder picker with your music folders, Downloads, drives and *New folder…*). The files are moved there as each one finishes, and it's remembered across restarts. Settings → Soulseek → *Download folder* changes where ordinary downloads go (*Default* puts it back). The Downloads panel shows progress, your place in the user's queue, where it's going, failures (with *Try again*), and cancels.

**Right-click a folder or files** (click to select songs in a folder; Ctrl or Shift for more) for the menu Soulseek clients have: *N File(s) Selected*, Download File(s), Download File(s) To…, Download Folder(s) (the whole folder as the user has it now, not only the files the search matched), Download Folder(s) To…, Browse Folder(s), File Properties (size, format, bitrate, sample rate, length, the user's slots and speed), Copy ▸ (file paths, names, folder path, `slsk://` links, username, artist and album) and User(s) ▸:
- *Send Message* — a conversation window, kept up to date while it's open (the *Messages* button lists them, with unread counts).
- *Show User Info* (online or away, privileged, upload slots, queue, their description), *Browse Files* (everything they share: folders with a filter, files, download any folder), *Show IP Address*.
- *Add to Buddy List* (a ★ on their results, which rank higher; your buddies are served first when they download from you), *Ban User* (they can't download from you and their results are hidden), *Ignore User* (results and messages hidden), *Block User's IP Address*, *Ignore User's IP Address* — ticks, like the originals. Bans and blocked addresses go to the Soulseek engine's own blacklist. Settings → Soulseek → *People* lists everyone and takes them off.
- *Select User's Results* shows only that person's folders (the chip in the filter bar puts everyone back).

**Playlists from other services.** The *+* next to *Streaming playlists* in the sidebar imports a playlist (or album) by its link from **YouTube Music** (and YouTube playlists), **Apple Music**, **Spotify** (any public playlist, even without connecting), **Deezer**, and album or song links from Tidal, Amazon Music, Qobuz, Bandcamp, SoundCloud and others. Tidal and Amazon only show playlists to apps you sign in to, so for those — or any other service — paste a list of songs (*Artist - Title*, one a line) or open a CSV export (TuneMyMusic, Soundiiz and Exportify all make one for free). Each playlist opens like a Spotify one: songs you have play here, the rest are greyed. Right-click it in the sidebar to update it from the service, copy its songs or remove it.

**Missing songs → Soulseek.** In any streaming playlist, hover a song you don't have for *Find song* and *Find album*, or right-click it: *Find the song on Soulseek*, *Find the whole album on Soulseek* (when the service didn't say which album it's on, Meowzter looks it up), *Get this song from Soulseek…* and *Get the whole album from Soulseek…*. **Get the missing from Soulseek…** at the top fetches the whole playlist: choose *Each song* (the best copy of each one file) or *Whole albums* (every album the songs come from, once each), the format and quality you want (it starts from your Soulseek filters), whether to skip songs you already have, whether to settle for the best there is when your quality isn't available, and where to save (your download folder, or any folder). It then searches for each in turn — three at a time, a few seconds each — checking the title, the artist and the length, preferring people with a free slot and a fast connection, and asks for the best match. Each line shows what it found (*FLAC 16/44.1 · from someone*) or why not, with *Search by hand* and *Try again*. Close the window and it carries on; the playlist's button shows how far it's got.

**Links in the Soulseek search.** Paste a link to a song or an album from Spotify, YouTube Music, Apple Music, Deezer, Tidal, Bandcamp or most anywhere into the Soulseek search and it searches for that artist and title. For a song, a chip over the results offers *Search the album instead* (and back). Paste a playlist link and you can get its songs straight away, or keep the playlist in the sidebar.

**From Spotify to Soulseek.** Right-click a Spotify album → *Find on Soulseek*, or a song in a Spotify playlist → *Find the album on Soulseek* (or *Copy artist and album title*), and the Soulseek tab searches for it — without the "(Remastered 2011)"-style extras that only get in the way of a folder search.

Meowzter doesn't download from Spotify — that would mean getting around the copy protection on its streams.

**Staying in Soulseek's good books.** The Soulseek server bans clients that search too much too fast (30 minutes, "too many operations"). Meowzter now sends one search per query, spaces searches out, never repeats the same words within a few minutes (it reuses the results it already has), and gets playlists one song at a time. If the server bans you anyway, Soulseek shows *Paused by the server · back in N min* and waits it out — it doesn't reconnect early or try to get around it. Each search gets its own tab under the filters; the right-click menu for files can be trimmed and reordered in Settings → Soulseek.

## Friends

**Adding someone.** *Add a friend* is one box: type their Meowzter name (`jam#0423`) or their Soulseek name and press Enter. A Meowzter name is looked up through the friends you already have and the request goes straight to them; a Soulseek name gets a short Soulseek message carrying your invite, which their Meowzter picks up and lists under *Requests* in the social menu to accept or decline (Soulseek has to be running on both ends). Codes still work: in Settings → Sharing & friends → *Invite codes and connection…*, *Make code* gives you an invite (good for one person, for a week) to send them; they paste it under *Got a code?* — or you paste theirs. *A code anyone can use* is one you can leave in your Soulseek profile or a post: anyone who sees it can add you, until you *Turn off*. When you look at a Soulseek user who has one in their profile, their info offers *Add as friend*.

**How it connects.** Turning Friends on opens a small second server (port 47815, changeable under *Connection*) that only answers friends: each one has a secret made when they joined. On the same network it just works. Over the internet, at least one of you needs that port forwarded on the router (or a tunnel); type the address friends should use under *Connection* and it goes into your codes. Each copy checks in with its friends every few seconds, so if only one of you is reachable, you still both see each other.

**Opening the port.** With UPnP on the router (most have it), Meowzter asks the router to open the friends port itself and puts the address it gets into your codes — *Connection* shows whether it worked. Turn it off there if you'd rather not.

**Encrypted.** Everything between friends — check-ins, messages, shelves, whole songs — is encrypted end to end (X25519 keys, ChaCha20-Poly1305). Your key's public half travels in your invite codes; friends made before this upgrade swap keys by themselves the first time both have updated. Each request carries a sealed stamp instead of a password, so nobody watching the network can read it, change it, replay it later or pretend to be you. If you reinstall and lose your key, your friends' copies take the new one when yours proves who it is with the secret you were given when you became friends.

**When neither of you can reach the other**, a friend you both have passes things on — still sealed, so they can't read it. (Songs from a friend's library need a direct connection.)

**Your name** is your name plus four digits, like `jam#0423`: the digits come with your copy of Meowzter and never change, so two friends called Jam are told apart.

**The social menu** is the button at the top right. Its dot is your status and its number your unread messages. Right-click it to set your status: *Online*, *Away* or *Appear offline* (friends see you as offline and don't see what you play). You go *Away* by yourself after ten minutes without touching anything, and come back when you do. Click it for the pull-out:
- Everyone you can message, online first, with what they're playing. Click one to talk. Messages go over Soulseek when they have a Soulseek name in their profile (and Soulseek is running), and straight over the friends link when they don't. People you've talked to on Soulseek who don't use Meowzter are listed too. The menu closes when you click anywhere else.
- **Drag songs, albums or playlist songs onto the social button**: hold them over it for a moment and the menu opens; drop on a friend and they wait above the message box. Type a few words to go with them, or just press Enter (or *Send*) to send them alone. Each goes as a card (a link on the service you share from); an album goes as the album.
- **Links become cards** — YouTube, YouTube Music, Spotify, Deezer, Apple Music, SoundCloud, Bandcamp: the picture with a play button beside it, the title and artist. Play plays it here (the same recording a YouTube link points to); right-click gives everything the menu of a song has (play next, queue, radio, download, find on Soulseek, share…) plus *Copy link*. Clicking an album or playlist card opens it.
- **Listening parties**, like Spotify's Jams: the party button next to the lyrics button (green while a party is on), or *Start a listening party* in the social menu, which then shows a green link icon — click it to copy the link again. While a party is on, a slim bar above the player shows it, with a small square for each person listening (click one for their profile). The link (`cdshelf://party/…`) (`cdshelf://party/…`). Anyone who opens it — clicked in a chat, pasted into *Paste a party link to join*, or clicked anywhere on Windows, where the desktop app registers `cdshelf://` links — joins: they're added as a friend if they weren't one, and their player follows yours to the moment. *End party* makes the link stop working.

**Share** is in the right-click menu of every song and album: *Copy … link* (YouTube unless you pick another service in Settings → Sharing & friends: YouTube, YouTube Music, Spotify, Deezer, Apple Music or SoundCloud), *Copy link for…* any of the others, *Send to* a friend (it lands in your conversation as a card), and *Listening party link*. When the service hasn't got the song (or Spotify isn't connected), the YouTube link is used and the top bar says so.

**What you get from friends.**
- **Reactions**: on a friend's profile, the heart and flame next to what they're playing tell them you like it; theirs show at the top of your social menu.
- **Taste match** on every friend's profile: how alike your shelves are (artists in common, weighted by how much of each you both have), the albums you both have, and theirs you'd probably like.
- **What they're playing**, in the sidebar and the social menu, with their status (green online, amber away, grey offline) on their picture everywhere.
- **Profiles**: your picture, a banner, a full-screen picture (*Full view* shows it filling the screen with what you're playing over it), a few words, a colour, your Soulseek name and your Last.fm name. *Your profile* is at the top of the Friends list; *Edit profile* changes it. Profiles show:
  - **Pinned albums** — right-click any album → *Pin to my profile*, with a few words about it. Friends can play a pinned album straight from your profile (your own files reach them as MP3s) and **leave comments** on it; you can edit what you wrote or unpin it.
  - **Best rated** — your 4- and 5-star songs, playable by friends the same way.
  - **Last.fm** — with a Last.fm name in the profile and a Last.fm API key in Settings → Sharing & friends (free at last.fm/api): plays and artists in total, top artists and albums this month, what was played lately and loved songs. Click any of them to play or open it.
  - Their library and playlists underneath.
- **Their library**: every album and playlist they have. Open one and play it — songs you have play from your files; the rest come from them, made into 192 kbps MP3s on their computer as you play (with ffmpeg; the files themselves without it), so you hear their exact copy.
- **Listen along**: on a friend's profile, what they're playing updates live, with a small progress bar and *Listen together* (or through a party link). Your player follows their queue to the moment — the clock difference between your computers is measured and drift is corrected by nudging the speed a hair (a big gap jumps). Pause, skip and seek follow them; playing something yourself leaves. *Add to the shared queue* on any song (right-click) puts it in the queue you're both hearing.
- **Shared playlists**: *New shared playlist…* (right-click any songs → *Add to a shared playlist*), or *Mix our libraries* on a friend's profile for one made of songs from both of you (the ones you both have first). Everyone it's shared with can add, drag songs into order and play it; each song says who added it. The real copy lives with whoever made it, and the others pick up changes within seconds. *Keep on Spotify* makes a collaborative playlist on your Spotify with the same songs in the same order and keeps it updated as you change the shared one; songs friends add on Spotify come back in. Songs Spotify doesn't have (files only one of you has) stay in the Meowzter playlist and play from that friend.
- In the Search tab's downloads, right-click a download for *Play*, *Open the album*, *Show in folder* (Explorer/Finder), *Find in library*, the user's profile (their Meowzter profile if they're your friend and put their Soulseek name in it — otherwise their Soulseek info with their picture), *Browse files*, *Message*, and *Copy*.

## Getting music

**Search** (the tab at the top) is one box for everything. The queue opens over it too, and songs and albums from the results drag into the queue, a playlist or a chat. Chips choose what shows — *All*, *Songs*, *Albums*, *Artists*, *Playlists*, *YouTube*, *SoundCloud*, *Bandcamp*, *Soulseek*, *Torrents* — and several can be on at once (click one, then click others to add them; *All* goes back). *All* shows a top result, songs, artists, albums and playlists from the open catalogue (Deezer's) next to what's in your library, then Soulseek's folders. Suggestions drop down as you type — artists, songs, albums and finished searches, only of the kinds the chips are on for (↑ ↓ and Enter pick one; Enter on nothing just searches). The library's search box suggests from your library the same way. Each search gets its own tab under the filters, and switching tabs switches everything shown. Format and quality filters that can't go together (MP3 and Lossless) let go of each other. Playlists found this way open without being saved; *Save to library* puts one in the sidebar (nothing downloads unless you ask — *Download the N missing…* is there when you want it). Paste a link from Spotify, YouTube Music, Apple Music, Deezer or most anywhere and it searches for that.

**Albums you don't have** open in the same album view as yours (cover, songs, *Play*, *Download*, *Queue*) — from the album name or cover in the player bar, an artist's page, a playlist's album column, or *Go to album*. Only search results use the list view. The songs of it you do have play from your files.

**Songs downloaded one at a time keep their place**: a song saved with only its album's name gets its track number from the album's tracklist, so an album collected song by song plays in order, not alphabetically. **Editions are one album**: a playlist song from "DAMN. COLLECTORS EDITION." or "Rumours (Deluxe)" finds your copy of the album, and its album view opens.

**Albums come complete.** *Download* on an album you don't have gets every song on it: when the copy someone shares on Soulseek is short of some, the rest come from the stream into the same folder, tagged to match. *Fix conflict* and *Find missing* on an album you have fetch its missing songs the same way. **Issue resolved** (next to those buttons) tells Meowzter the album is right as it is: no more warnings or faded "missing" songs for it.

**Deleting what's playing:** the album goes, apart from the song playing, which goes when it ends.

**Drop a link anywhere** (from a browser or a chat — Spotify, YouTube, Apple Music, Deezer, SoundCloud, Bandcamp…) and the Search tab opens on it, with its download buttons.

**Downloads finish whole.** Every download (Soulseek, YouTube, torrents, a streamed album) has an ×. An album still downloading is kept out of your library until every song is in, so you never see half an album; if some don't come, *Keep the N that came* puts what arrived in the library, and × stops it and throws the rest away. An album downloaded from the streaming sources is fetched three songs at a time into a holding folder and moved into the library when it's complete.

**Songs you don't have stream.** Anywhere a song isn't in your library — a chart, a streaming playlist, a search, an artist's page, a song missing from an album — pressing play streams it. The song is asked of YouTube Music the way its own apps ask (what Metrolist does), so it starts in about a second; SoundCloud and Bandcamp songs come from there, and Soulseek is the fallback. It's fetched into a cache (not your library) and played while it's still arriving, the next song is fetched ahead, and streamed songs run into each other gaplessly like your own files. While a song is on its way the play button turns into a spinning ring and whatever was playing carries on until the new one is ready — no silence. In playlists and radios, songs that will stream are written in green; in your own albums, the songs a copy is missing stay faded. A song counts as yours even when its title is written differently (*Remastered 2011*, *2019 Version*, a different case or punctuation) or it sits at the same place on the album with the same length, so it isn't listed twice. The download button in the player bar gets the song that's streaming; right-click it for *Download song* or *Download album*. The **download arrow** at the right of the transport gets the playing song (or, from its menu, its album) with no questions, in the format and quality from your Soulseek filters; the same *Download* button sits next to *Play* on playlists, radios, albums found online and artist pages. YouTube is asked the way the Metrolist app asks it (its innertubex research): the visionOS app first, then the Android VR builds, and any that stops working part-way through a song is set aside for a while — yt-dlp is the last resort. Streams arrive in pieces, several at once, so playing starts after the first few hundred kilobytes, and a dropped connection only means that piece is fetched again — the song plays to its end.

**No pop-ups about it.** A song being downloaded shows a thin ring in place of its length that fills as it arrives, and its row comes up to full strength when it's done; a song whose tags are being written shows the same ring. Everything that happened is in **History** (the clock at the top right pings); only something that went wrong is said in the top bar.

**Song radio.** Right-click a song → *Create song radio* (red), or an album → *Create album radio*: a new tab with fifty songs that go with it — YouTube Music's own radio for the song, so it's the same mix its *Start radio* plays — and they join the queue below anything you queued yourself. Concert recordings, remixes, extended and dance mixes, edits, acoustic and sped-up versions the radio mixes in are played as the original record instead, and the radio always starts with the very song you made it from (unless that song is itself a live version or a remix). Like Spotify, the radio part of the queue clears as soon as you play an album; *Save as playlist* keeps it. Making one from inside an open album takes you straight to its tab.

**Discover** (sidebar) shows what's hot, grouped by where it comes from: Spotify (today's and this week's top songs, by country, and Viral 50 — read from Spotify's charts with kworb's public mirror as a fallback when open.spotify.com won't answer), Billboard (Hot 100, 200, Global 200, Artist 100), Apple Music (by country), Deezer and the UK Official Charts — as a list or a grid. *Play* and *Shuffle* stream the chart.

**Artists.** Every artist's name is a link — in albums, song lists, the queue, the player bar, search — to their page: popular songs, the whole discography (Deezer's and YouTube Music's together, so new releases and the songs they feature on are there too) — what's in your library ticked, what's missing faded, filter by albums, singles, features, in your library or missing — and *Fans also like*. A missing album opens with its songs ready to stream or download. Album names in the player bar open the album the same way.

**Albums with problems.** An album with the same song twice gets *Fix conflict*: pick which copy to keep (the best one is picked for you) and remove or delete the rest. An album with songs missing gets *Find missing*: the songs it lacks, to play or download. Both are on the open album and in its menu.

**Tidy up, album by album.** *Tidy up → Album by album* goes through every album with something to fix, one at a time (← and → or the arrows): what's wrong with it — songs on it twice, songs on other albums too, songs missing, low-bitrate MP3s, songs without tags, no cover — each with its fix, plus *Edit tags*, *Open* and *Looks right*.

**History.** The clock at the top right lists what's happened: downloads that finished or didn't, tags written, covers changed, playlists saved, albums removed.

**Torrents.** Meowzter comes with no sources. *Set up torrents* (in Search's *Torrents* chip, or Settings → Downloads) finds Jackett or Prowlarr and qBittorrent, Transmission or Deluge on your computer, reads their keys from their own settings, and switches it all on — or says what to install. Results come with seeds, size and quality; *Get* sends one to your torrent app, finished ones land in the library, and *Tag from the catalogue* matches them with MusicBrainz / iTunes / Deezer.

**YouTube Music, SoundCloud and Bandcamp.** They're search chips (songs, albums and playlists found there play and download like anything else — the song's own audio, tagged) and sources for streaming. Settings → Downloads → *YouTube*: pick the browser you're signed in to YouTube with and *Sync*, and your liked songs (*Your Likes*) and your playlists appear under *Streaming playlists*, updated like any other; Google doesn't allow signing in inside apps, so the browser's own sign-in is used. *SoundCloud*: your profile name brings in your likes and your sets.

**yt-dlp and ffmpeg** are fetched by Meowzter itself the first time it runs without them (yt-dlp from its releases; ffmpeg as a static build for Windows and macOS, and on Linux from your package manager), into its own tools folder — nothing to install. Settings → Downloads shows them and can fetch them again.

**VPN check.** Settings → Downloads → VPN finds Mullvad, Proton VPN, NordVPN, Private Internet Access, Windscribe, ExpressVPN, Surfshark, IVPN, Cloudflare WARP, CyberGhost, AirVPN and plain WireGuard / OpenVPN by themselves (or pick yours). With *Warn me before downloading without it* on, a download started while it's off asks first — *Cancel* or *Download anyway* — and if it drops while downloads run, you can *Cancel downloads* or *Ignore*. *Remember my choice* stops asking; Settings brings the question back. A shield in the top bar shows the state.

## Keyboard

| Key | Action |
|---|---|
| Space | Play / pause |
| Ctrl ← / → | Previous / next song |
| ← / → | Seek 5 s · flip the crate · switch CDs when one is open |
| Enter | Open or close the case |
| ↑ / ↓ · + / − | Volume (↑ / ↓ also turn the open case over) |
| Ctrl + / Ctrl − / Ctrl 0 | Bigger / smaller albums (more on screen) / normal size |
| / | Search |
| E | Edit tags of the open CD |
| Ctrl+E | The Tags tab (Ctrl+S saves there) |
| ↑ / ↓ (crate) | Previous / next row |
| Q · L · V | Queue · Lyrics · Equalizer |
| F11 · F | Full screen |
| Ctrl+T · Ctrl+W · Ctrl+Tab | New tab · close tab · next tab |
| Alt+← / → | Back / forward in the tab |
| S · R · M | Shuffle · Repeat · Mute |
| Esc | Close whatever is open |

## Tests and builds

`tests/run_all.sh` runs everything: it builds Meowzter, the unit tests, makes small test libraries, starts a stand-in for the internet (`tests/mock.py`) and two copies of Meowzter that become friends, and runs the API tests and the browser tests (Playwright) against them. It needs ffmpeg and `pip install playwright && playwright install chromium`. `--release` tests the release build.

`.github/workflows/build.yml` builds Windows, macOS and Linux on every push, runs the tests, starts each build once to check it answers, and keeps the builds; pushing a tag like `v26` publishes them as a GitHub release (with the Windows setup program, built by Inno Setup from `packaging/windows/meowzter.iss`), which is where the built-in updater looks.

## Where your data lives

Everything that's yours — app settings (theme, volume, tabs, lyrics style…),
folders, ratings, play counts and playlists — plus the play log (`cdshelf.db`, which also holds the scan cache) and window
size live in `%APPDATA%\CDShelf` (Windows), `~/Library/Application
Support/CDShelf` (macOS) or `~/.local/share/CDShelf` (Linux). The browser and
desktop versions share them. Set `CDSHELF_DATA` to put them elsewhere.

Imported streaming playlists are kept in `imported-playlists.json`. Friends, shared playlists and your profile are in `friends.json` (pictures in `profile/`; MP3s made for friends in `friendcache/`, at most about 2 GB). Which YouTube Music song a title is gets remembered in `webfinds.json` for a month. Spotify and Soulseek connection details (your Spotify sign-in, your Soulseek name and password, the engine's private key) are kept separately in `connections.json` there, so they never go into a settings backup. The imported Spotify library is `spotify_library.json`; the Soulseek engine and its settings live in the `slskd` folder.

**Backups:** Settings → *Your settings & backup* → **Export backup** saves one
`.json` file with all of it; **Import backup** restores it after a reinstall or
on another computer. Ratings are kept in Meowzter rather than written into your
files.

## Not there yet (compared with MusicBee)

Crossfade, ReplayGain, Last.fm scrobbling, auto-organising
files into folders, CD ripping, format conversion, device sync, podcasts and
internet radio. The browser plays whatever formats it supports natively —
Chrome/Edge handle MP3, FLAC, AAC, Opus, OGG and WAV; APE, WavPack and Musepack
files are tagged and shelved but won't play.

## Project layout

```
src/server.rs        HTTP API (axum): library, streaming with range requests, tags, lyrics, settings, backup
src/main.rs          `cdshelf` — the server, opened in your browser
src/bin/desktop.rs   `cdshelf-desktop` — the server in-process plus a native window (wry/tao, WebView2 on Windows)
src/library.rs       folder scanner + incremental cache, album grouping, cover discovery
src/tags.rs          tag + cover reading/writing (lofty)
src/lookup.rs        MusicBrainz / Cover Art Archive / iTunes / Deezer clients, LRCLIB / NetEase lyrics
src/online.rs        Spotify (your library and playlists) and Soulseek (through slskd)
src/websrc.rs        YouTube Music / SoundCloud / Bandcamp: search, suggestions, artist profiles, streaming in pieces
src/buddies.rs       Friends: invites, the friends port, status, now playing, shelves, MP3 streams, messages, profiles and pins, shared playlists, listening along and parties
src/share.rs         share links on each service, what a pasted link is (chat cards), pictures for songs without one, Last.fm
src/engine.rs        runs the Soulseek engine (slskd) in the background
src/imports.rs       playlists and links from YouTube Music, Apple Music, Deezer, Spotify, CSV / text lists
src/store.rs         settings, ratings, plays, playlists, folders (JSON)
src/db.rs            cdshelf.db (SQLite): the scan cache, the play log, the year in review's numbers, small settings
src/seal.rs          end-to-end encryption between friends (X25519, ChaCha20-Poly1305 frames)
src/scrobble.rs      the play log's API and scrobbling (Last.fm, ListenBrainz)
src/remote.rs        the phone remote (its page, its port, the QR code)
src/homeserver.rs    --server: no window, signing in with a code, starting with the machine, updating itself
src/identify.rs      identifying songs by sound (Chromaprint fpcalc + AcoustID)
src/update.rs        updating itself from GitHub releases
tests/               run_all.sh, the API and browser tests, the stand-in internet (mock.py), test libraries
web/                 the interface — embedded into the binaries at build time
web/js/              the app's script in parts (joined in name order and served as one /app.js);
                     00-web.js and 00b-local.js are the browser version (reaching your computer, or on its own)
web/remote.html      the phone remote's page
hub/web/install.sh   the home server's installer (the Hub fills in its address and the repository)
web/case3d.js        the 3D jewel case and the crate: model, glass/disc shaders, glow and glints, mirror floor, spring motion
web/vendor/          three.js r185 (MIT licence, see THREE-LICENSE.txt)
web/fonts/           Inter (SIL Open Font License, see INTER-LICENSE.txt)
```

For live UI editing, run with `CDSHELF_WEB_DIR=web` and just refresh the page.
