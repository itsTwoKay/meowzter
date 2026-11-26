"""Makes the test libraries: a few small albums of short tagged songs (ffmpeg sine tones)."""
import os, subprocess, sys
root = sys.argv[1]
ALBUMS = {
    "lib": [("Chrome Angels", "Millennium Bug", 2001, 4), ("Velvet Static", "Night Bus", 2015, 3), ("Ana Sol", "Me Niego", 2010, 3)],
    "lib2": [("Paper Tigers", "Lowlands", 1998, 3), ("Chrome Angels", "Millennium Bug", 2001, 2), ("Mono Lake", "Blue Hours", 2020, 3)],
}
for lib, albums in ALBUMS.items():
    for ai, (artist, album, year, n) in enumerate(albums):
        d = os.path.join(root, lib, artist, album); os.makedirs(d, exist_ok=True)
        cover = os.path.join(d, "cover.png")
        if not os.path.exists(cover):
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x{(ai * 0x335577 + 0x224466) & 0xffffff:06x}:s=300x300", "-frames:v", "1", cover], check=True)
        for i in range(1, n + 1):
            f = os.path.join(d, f"{i:02d} Song {i}.mp3")
            if os.path.exists(f):
                continue
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"sine=frequency={220 + 40 * i + 7 * ai}:duration={6 + i}",
                            "-metadata", f"title=Song {i}", "-metadata", f"artist={artist}", "-metadata", f"album_artist={artist}", "-metadata", f"album={album}",
                            "-metadata", f"track={i}/{n}", "-metadata", f"date={year}", "-c:a", "libmp3lame", "-b:a", "128k", f], check=True)
print("fixtures ready")
