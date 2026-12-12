# Running FastBooks on a Linux laptop

The laptop holds the only copy of your books and runs FastBooks all the time. You open it in a browser from any of your devices through Tailscale, a free private network. Nothing is exposed to the internet.

Commands below are for Ubuntu, Linux Mint, Pop!_OS and Debian. Fedora alternatives are noted.

## 1. Check the laptop

```sh
cat /etc/os-release | head -3
```

## 2. Install Node.js 24

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v          # should print v24 or newer
```

Fedora: `sudo dnf install nodejs24` (or `nodejs`, if `node -v` shows 24 or newer).

## 3. Install Google Chrome (for invoice PDFs)

```sh
wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y ./google-chrome-stable_current_amd64.deb
rm google-chrome-stable_current_amd64.deb
```

Fedora: `sudo dnf install chromium`. Avoid the Snap version of Chromium; its sandbox blocks making PDFs.

## 4. Install Tailscale and sign in

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

Open the link it prints and sign in. Use an account with two-factor authentication turned on.

In the Tailscale admin console (login.tailscale.com), under **DNS**, make sure **MagicDNS** and **HTTPS Certificates** are enabled. FastBooks's private HTTPS address needs both.

## 5. Copy FastBooks over from Windows

On Windows, **close FastBooks first** (close its console window), so the data is not changing while it copies. Then in PowerShell on Windows:

```powershell
scp -r F:\FastBooks YOUR_LINUX_USER@LAPTOP_ADDRESS:~/fastbooks
```

Use the laptop's Tailscale name or local IP address for `LAPTOP_ADDRESS`.

## 6. Install the service

On the laptop:

```sh
sh ~/fastbooks/deploy/install-linux.sh
```

It prints the address to use, like `https://laptop.tail1234.ts.net/`.

## 7. Keep the laptop awake

```sh
sudo sed -i 's/^#\?HandleLidSwitch=.*/HandleLidSwitch=ignore/; s/^#\?HandleLidSwitchExternalPower=.*/HandleLidSwitchExternalPower=ignore/; s/^#\?HandleLidSwitchDocked=.*/HandleLidSwitchDocked=ignore/' /etc/systemd/logind.conf
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
sudo systemctl restart systemd-logind
```

Keep it plugged in. The battery covers short power cuts.

## 8. Use it from your other devices

Install Tailscale on your Windows PC and phone, sign in with the same account, and open the address from step 6. On a phone, use **Add to Home Screen** for an app-like icon.

On Windows, stop using the old copy so your books don't split in two: rename `F:\FastBooks\data` to `data-moved-to-laptop`.

## Updating the code

When FastBooks is changed on Windows, send the new code to the laptop from PowerShell:

```powershell
F:\FastBooks\deploy\update-laptop.ps1 YOUR_LINUX_USER@LAPTOP_ADDRESS
```

It copies only the code (`src`, `public`, `deploy`, `package.json`, `README.md`) and restarts FastBooks. It never copies the `data` folder, so your books on the laptop are safe. If an update changes the database, FastBooks backs it up first (`data/backups/before-update-…`).

Never copy the whole `F:\FastBooks` folder again after the first setup: that would replace the laptop's books with the old Windows copy.

## Day to day

| Task | Command (on the laptop) |
|---|---|
| Is it running? | `systemctl status fastbooks` |
| Recent messages | `journalctl -u fastbooks -n 50` |
| Restart after updating the code | `sudo systemctl restart fastbooks` |
| Stop it | `sudo systemctl stop fastbooks` |

## Backups

Daily database backups are kept in `~/fastbooks/data/backups`, on the same disk. Also copy the whole `data` folder somewhere else regularly, for example from Windows:

```powershell
scp -r YOUR_LINUX_USER@LAPTOP_ADDRESS:~/fastbooks/data "D:\FastBooks backup\data-$(Get-Date -Format yyyy-MM-dd)"
```

## Security notes

- Only devices signed in to your Tailscale account can reach FastBooks. If you lose a device, remove it at login.tailscale.com.
- Turn on automatic security updates: `sudo apt install -y unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades`.
- If the laptop's disk is not encrypted, anyone who takes the laptop can read your books.
