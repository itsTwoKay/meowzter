# What's new in Meowzter

**New in 0.39**
- **The website works on its own.** Open it and press *Listen*: no account, nothing to install, nothing running on a computer. Choose a folder or some songs (or drop them on the page) and they play from that device; nothing is uploaded. Their tags, covers and lyrics are read in the browser, and ratings, plays, playlists and Year in review are kept there too. Signed in, it plays from your computer when that's on and from the browser when it isn't (*Music from* in the devices menu switches between them).
- **A home server, for when your computer is off.** Run Meowzter with no window on an always-on machine at home (an old laptop, a Raspberry Pi, a mini PC) and the website plays your library from it, YouTube and Soulseek included, since it's at home like you. The website's account page → *Home server* gives a short code and the one line to run; it starts with the machine and updates itself when nothing's playing. There's a Raspberry Pi (64-bit ARM) build now.
- **A lighter website.** It sends the app compressed, and only once: after that the browser keeps it.
- **A new phone remote.** The whole cover, tinted with its colours; shuffle, repeat, love, seek and volume; the queue (tap to jump, drag to reorder, play next, remove); your library by album with search. It can go on the phone's home screen.
- **No more skipping loop.** When songs can't be fetched, playback stops after three in a row and says why, with a button to the fix. A song whose file disappeared while Meowzter was open (a drive pulled out) streams instead, and a song that couldn't be found isn't tried again straight away.
- Settings → Downloads → *Helper tools* → **Test playback from YouTube** checks each step and shows which one fails.

**New in 0.38.1**
- Opening and closing the library and the queue: the title bar no longer slides off the edge, panels unfold in their own space instead of crossing each other, and the queue's songs show as it opens.
- With more rows than the width needs, the albums sit together in the middle instead of spread apart.

**New in 0.38**
- **Playback that keeps working when YouTube changes.** Settings → Downloads → *Helper tools* shows yt-dlp, Deno and ffmpeg with their versions and an *Update* button (yt-dlp also updates itself daily; *Daily* builds get YouTube fixes first). Meowzter also fetches its YouTube settings from GitHub every few hours, so a YouTube change can be fixed without a new release. When the quick way fails, yt-dlp now fetches the song itself and it plays as it arrives.
- **Music on an unplugged drive plays anyway.** Those albums and songs look as they always did (covers kept) with a small file mark; press play and they stream, with a green cloud while they do.
- **Smooth sidebar and queue.** Opening or closing them no longer lays the page out every frame: the albums glide to their new places.
- **Rows and columns are separate.** Each counter changes only itself.
- **No half-loaded albums.** Albums appear once their cover is ready, the first screen all at once, and covers just past the screen are fetched ahead.
- **Dragging is Meowzter's own.** Songs and albums drag into the queue, playlists and friends without the system's drag (no more "drop the link" cover): a little fanned stack of covers follows the pointer and lands with a ripple, or flies home.
- **Autoplay.** When the queue runs out, it keeps playing music like the last song (Settings → Playback).
- **Practice.** Slow a song down (or speed it up) without changing its pitch, and loop the part you're learning: `[` and `]` set the loop, `<` and `>` change the speed, `P` opens the panel (or add its button to the player bar).
- **Rediscover.** A smart list of songs you loved and haven't played in half a year.
- **Fades** can no longer leave a song silent.

**New in 0.37**
- **Lyrics in your language.** *Translate* under the lyrics puts each line's meaning beneath it, in the language you pick (with a second one for songs already in yours). *Original only* takes it away.
- **Library radio.** Right-click a song or an album (or the player bar's radio button): an endless mix from your own music, the artist and ones like them, never the same artist twice in a row.
- **Smoother changes.** Pausing, playing and skipping fade instead of cutting (Settings → Playback; Crossfade is there too).
- **Your year as a picture.** *Share your year* in Year in review makes a phone-sized card (your top artists and songs, minutes, the cover of the year) to save, copy or share.
- **On your phone's home screen.** The browser version installs as an app (*Install* on Android, *Share → Add to Home Screen* on iPhone): full screen, its own icon, and the song with its controls and progress on the lock screen.
- **Music for when there's no signal.** In the browser version, right-click an album → *Keep on this device*. It plays from the phone with no connection, and when your computer can't be reached the app opens with what you kept. Settings → *On this device* lists them and the room they take.
- **Shared playlists, live.** Friends' changes show within a second or two (new songs light up), you see who else has it open and who changed it last, anyone can take songs out, and two people adding at once both land.

**New in 0.36**
- **Meowzter in the browser.** Sign in on the website and press *Listen*: it's the whole app, playing from your computer. The browser connects straight to your computer (the website only introduces them), and where a network won't allow that, through the website instead. A banner offers the app (✕ puts it away). On a phone it has a phone layout: albums two across, a slim player and a bar along the bottom.
- **Devices, like Spotify.** Every computer, browser and phone on your account knows what the others are playing; one plays at a time. The devices button in the player bar moves the music to another place from the same moment, and while another place is playing, this player bar shows it and works it.
- **The Hub keeps itself up to date** from the GitHub releases, and Meowzter's own Hub is where everyone signs in (no server address to type). The server settings only show on the computer that set the server up.
- **One-click Spotify** once Meowzter's Spotify app is registered (the website brings you back to Meowzter).
- Settings → **Equalizer**: a drawn curve, and profiles of your own to save, rename, update and delete. The spectrum in the player bar still opens it.
- Settings → **Player bar**: turn any button on or off, drag them into order, and add others (another device, love, song radio, add to a playlist, go to the album, downloads, history). *Edit layout* is gone; the player bar's place and the queue's side are in Appearance.
- **Interface size**: Ctrl + and Ctrl − (album size moved to Ctrl Shift + and −).
- The sidebar and queue open smoothly, and dragging their edges is smooth, with any size of library. Rows 1 and 2 really show 1 and 2 rows.
- Now Playing is the queue: drag songs up and down it. Find artwork keeps every cover it finds. Album downloads show a round ring with the percentage; pages load with a round spinner; tabs only fade.
- No browser menus on right-click (text boxes get Cut, Copy and Paste). Friends lists don't show you or #numbers.
- A new website.

**New in 0.35**
- The Meowzter name at the top left is the app's menu (File, Edit, View, Controls, Tools, Friends, Help, with their shortcuts). Settings are in it (or Ctrl+,); the gear button is gone.
- The lyrics background holds still: no more half-drawn pieces popping around on some graphics cards.
- The friends panel fades in; the listening-party bar fades up with a light running along it and the listeners arriving one by one.
- Loading shows a still square filling from the bottom up instead of a spinning one.
- A new home page for the website, with screenshots and a *Download from GitHub* link.

**New in 0.34**
- A Windows setup program (`meowzter-setup-windows-x64.exe`) with install options, a proper uninstaller, and the disc icon on the program files. The website's Windows download is now the setup program; the zip stays as the portable version.

**New in 0.33**
- Profiles: the picture sits in the banner, the #number shows on hover, and clicking the name copies it. Pick a page colour with a new colour picker. The page keeps its colour while songs change; an album opened from it wears the album's colours, then fades back. Right-click pinned albums, best-rated songs and a friend's albums to play them, download them from that friend (their own files), or use the usual download options. The picture and the now-playing bar no longer reload while you look at a profile, and a small cover sits beside what's playing.
- Tags is a button next to History instead of a tab. Playlists have column names (title, album, length). The friends panel lists you first and is only as tall as it needs to be.
- Streams play the version you picked (a salsa, acoustic or live version is its own song now). A song radio started from the song that's playing keeps playing it and queues the rest.
- Missing songs being downloaded show a ring with their percentage. Downloaded songs get their folder's cover embedded, or one is found online.
- Spinners, playing bars and colour changes move even when Windows' "Animation effects" is off (Settings → *Less motion* is Meowzter's own switch now). Right-click menus open above everything, search suggestions close when you click elsewhere, and the desktop app never asks for clipboard permission.
- The listening-party button is a party popper, and the party bar closes with an ✕.

**New in 0.31–0.32: accounts and Meowzter Hub**
- *Settings → Account → Run your own Hub…* sets up a Hub on a $4 DigitalOcean server for you: paste a token, pick a free DuckDNS name (or your domain), and Meowzter creates the server, installs the Hub with HTTPS, makes your account and signs you in. *Update the Hub* and *Delete the server* are there afterwards.
- *Settings → Account*: sign in to a Meowzter Hub, a small server you run for about $4–6 a month (see `hub/README.md`). Then friends add you by username, requests reach you wherever you are, and friends who can't reach each other directly still see what's playing, chat and listen along, all sealed end to end. Songs still go friend to friend.
- Listening parties get a web link (`https://your.hub/p/…`) that anyone with an account can open to join.
- The Hub's website: create an account (with an email, or just a username), manage it, and *Open Meowzter*, which opens the Meowzter running on your computer in the browser and signs it in.

**New in 0.30**
- Duplicates: two versions of a song (*Me Gusta* and *Me Gusta (Version Salsa)*, a live take, a remix, a radio edit) are different songs; only remasters, explicit/clean and "feat." notes count as the same recording, and only when the lengths agree.
- Tidy up shows each album against its real tracklist: missing songs, doubles, songs out of place and ones that aren't on the release. *Auto-tag* is one click from there.
- *Delete and replace…* in an album's ⋯ menu: Soulseek copies of it, best quality first; pick one, check its files, and it's downloaded and swapped in (the old copy goes to the Recycle Bin, and stays if the download fails).
- Find missing tracks also looks on MusicBrainz and iTunes, tries the album's name without "Deluxe", "Remaster" and the like, and never remembers a failed lookup.
- The playing song's bars follow the music. Middle-click in the albums view scrolls (click to toggle, or hold).
- The open album's player bar matches the full-screen lyrics one, and the tracklist and *Sync lyrics* no longer sit under it.
- Faster album opening: cover colours and blurred backdrops are worked out by the server once and kept, so opening an album paints almost nothing.
