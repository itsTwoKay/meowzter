# Meowzter Hub

A small server that gives Meowzter accounts, friends by username, and listening parties that work from anywhere. It also serves the website (sign up, your account, and a page that opens your own Meowzter in the browser).

**What it carries:** sign-ins, who's friends with whom, who's online, friend requests, party links, and the small sealed messages friends' copies send each other (what's playing, chat, party sync, library listings). The apps seal these end to end before sending them, so the Hub forwards them but can't read them.

**What it doesn't carry:** music. Songs still go straight from friend to friend, which keeps bandwidth (and the bill) near zero.

**What it keeps:** a single SQLite file holding accounts (username, optional email, Argon2-hashed password), the computers signed in, friend links and pending requests. A nightly copy is made automatically.

## What it costs

- **A server: about $4–6 a month.** The Hub uses roughly 10–30 MB of memory, so the smallest plans are enough. Options include:
  - DigitalOcean: Basic Droplet, $4/mo (512 MB) or $6/mo (1 GB).
  - Hetzner: CX23 (Europe), about €5.49/mo after its 2026 price changes.
  - Any VPS running Ubuntu 24.04 works.
- **A domain name, needed for HTTPS.**
  - Free: a subdomain from DuckDNS (e.g. `meowzter-kay.duckdns.org`).
  - Paid: your own domain, about $10–15 a year.
- **Email (optional).** Only needed if you want password-reset emails. Resend's free plan sends 3,000 a month (100 a day). Without email, people who sign up with only a username can't reset their password, and reset links for email accounts are written to the server log.

## The easy way: from Meowzter (about 5 minutes)

In Meowzter, go to **Settings → Account → Run your own Hub…** and fill in:

- **A DigitalOcean token.** Make one at cloud.digitalocean.com → API → Generate New Token, with read and write access. It's used for this setup only and is never saved.
- **An address.** Either:
  - a free DuckDNS name: sign in at duckdns.org, add a subdomain, and copy your token from the same page; or
  - your own domain. If the domain's DNS is on DigitalOcean, the record is created for you. Otherwise, the app shows the server's IP address so you can point an `A` record at it.
- **Where the server should be, and its size.** The $4 plan (512 MB) is only offered in some regions, including New York, Toronto, London and Bangalore. Elsewhere you get the $6 plan.
- **The username and password for your account on the Hub.**

Then press **Create my Hub**. Meowzter:

1. creates the Droplet with an SSH key just for it;
2. points the address at the Droplet;
3. uploads the Hub and installs it (HTTPS, firewall, nightly backups);
4. creates your account and signs you in.

It shows each step as it goes. If a step fails, **Try again** picks up where it stopped and reuses the same server; it won't create a second one.

Afterwards, Settings → Account shows your server, with two options:

- **Update the Hub** uploads the Hub that comes with your version of Meowzter. No token is needed.
- **Delete the server** removes the Droplet and everything on it. It asks for the token again.

This uses the `ssh` and `scp` programs that come with Windows 10 and 11, macOS and Linux. On Windows, if they're missing, add them under Settings → System → Optional features → OpenSSH Client.

## Set it up by hand (about 15 minutes)

You need the `meowzter-hub` binary (in this zip at `hub/bin/meowzter-hub`, built for Linux x86-64; runs on Ubuntu 22.04+ and Debian 12+) and the `hub/deploy` folder.

1. **Create the server.** Choose Ubuntu 24.04 (or Debian 12) and the smallest plan, and add your SSH key.
2. **Point your domain at it.** Make an `A` record for `hub.yourdomain.com` that points to the server's IP address. With DuckDNS, enter the IP on its page.
3. **Copy the files to the server** (from the unzipped `cdshelf` folder):
   ```
   scp hub/bin/meowzter-hub hub/deploy/* root@YOUR.SERVER.IP:/root/hub/
   ```
4. **Install:**
   ```
   ssh root@YOUR.SERVER.IP
   cd /root/hub && sudo bash install.sh hub.yourdomain.com
   ```
   This installs Caddy (which handles HTTPS automatically), runs the Hub as a locked-down service, opens ports 80 and 443 in the firewall, and turns on the nightly backup.
5. **Open `https://hub.yourdomain.com`** and create your account.
6. **In Meowzter, go to Settings → Account,** enter `hub.yourdomain.com`, and sign in. Alternatively, open the website's **Open Meowzter** page on the same computer, which signs the app in for you.

Settings live in `/etc/meowzter-hub.env`. After editing it, run `systemctl restart meowzter-hub`.

| Setting | What it's for |
|---|---|
| `HUB_PUBLIC_URL` | The site's address, used in emails and party links |
| `HUB_GITHUB_REPO` | `owner/repo` on GitHub whose newest release the home page offers for download (Windows, macOS, Linux). Defaults to `itsTwoKay/meowzter`; `none` turns the download links off |
| `HUB_DOWNLOAD_URL` | One download link instead of GitHub releases (leave both empty to hide downloads) |
| `RESEND_API_KEY`, `HUB_MAIL_FROM` | Email for password resets and address confirmation. `HUB_MAIL_FROM` must be an address on a domain you've verified in Resend, e.g. `Meowzter <hub@yourdomain.com>` |

**Updating:** copy the new binary over, then run `sudo bash update.sh`.

**Logs:** `journalctl -u meowzter-hub -f`

**Backups:** `/var/lib/meowzter-hub/backups/`. Copy one of these somewhere off the server now and then.

### With Docker instead

From the project's root folder, run:

```
export HUB_DOMAIN=hub.yourdomain.com
docker compose -f hub/deploy/docker-compose.yml up -d
```

This builds the Hub from source, which needs about 2 GB of memory. Building on a 512 MB server will fail, so either build on a bigger machine or use the ready-made binary and `install.sh` instead.

### Pre-filling the Hub address in the app

If you build Meowzter with `MEOWZTER_HUB_URL=https://hub.yourdomain.com`, the address is already filled in under Settings → Account.

## How it works

- **Accounts.** An account is a username (3–24 characters) and a password (at least 8 characters), with an optional email. A username or an email works for signing in.
  - Passwords are hashed with Argon2id.
  - Sign-ups, sign-ins and resets are rate-limited per address.
  - A wrong username takes as long to reject as a wrong password, so nobody can tell which usernames exist.
- **Friends.** When someone adds a username, their Meowzter makes a one-time invite and the Hub delivers it to the other person's Meowzter.
  - If they accept, the two copies exchange keys. They connect directly when they can, and through the Hub when they can't.
  - The Hub only passes messages between copies that each list the other as a friend. The one exception is the first hello: it's allowed while a friend request is open, or when the other copy is hosting a party.
- **Online.** Each signed-in Meowzter keeps one long-poll open (at most 25 s). A copy counts as online while it keeps polling.
- **Parties.** Starting a party while signed in gives it a link like `https://hub.yourdomain.com/p/ab12c`. Anyone with an account can open it and join from their own Meowzter.
- **The website's Open Meowzter page** looks for Meowzter on this computer (on `127.0.0.1`, ports 7790–7795 and 7777–7780) and opens it in the browser. When you're signed in on the site, it passes along a one-time code, and the app asks before using it.

## Keeping itself up to date (0.36)

`install.sh` and `update.sh` put in `meowzter-hub-update.timer`: every hour it fetches the newest
`meowzter-hub-linux-x64` from the GitHub releases (`HUB_GITHUB_REPO`) and, if its version is newer
than the running one (`meowzter-hub --version`), swaps it in and restarts the Hub. `HUB_AUTO_UPDATE=0`
in `/etc/meowzter-hub.env` turns that off. The Meowzter that set the server up also updates it when
it carries a newer Hub.

## The browser version (0.36)

The Hub serves the app itself at `/app/`. A signed-in browser finds the account's computers
(`/api/acct/devices`), sends a WebRTC offer to one through the Hub (`/api/acct/offer`) and from then
on talks to it directly; a service worker (`/app/sw.js`) passes the app's `/api/…` requests down that
connection. Where a direct connection can't be made, `/api/acct/tunnel` passes requests through the Hub
(songs in 1.5 MB pieces). `/api/acct/state`, `/cmd` and `/poll` keep every computer and browser on an
account in step (what's playing, play here, next…). None of it is stored: it lives in memory.

On a phone it installs as an app (`/app/manifest.webmanifest`, with its icons). Albums kept on a device
are stored in the browser (Cache Storage), and the service worker plays them from there, and keeps the
app's own page, so it opens with no connection (0.37).

## A domain of your own

On the computer that set up the server: Settings → Account → the ⋯ next to *Your server* → *Move it to
a new address*. Point the domain's A record at the server first; the old address keeps working. To
make new copies of Meowzter use it, build with `MEOWZTER_HUB_URL=https://your.domain`.
