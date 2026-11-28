# What's new in Meowzter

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
