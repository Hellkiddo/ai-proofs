# Server setup: n8n with automatic HTTPS

Self-hosted n8n behind Caddy on an Ubuntu server (written for Oracle Cloud Always Free, Ampere/ARM or AMD).
Caddy gets the HTTPS certificate by itself. n8n is never exposed directly: only Caddy talks to it.

Use a **subdomain** (for example `n8n.example.com`) on a server of its own. Do not point n8n at
the domain your main website runs on: Caddy would answer for that domain and the website would go offline.

Replace `n8n.example.com` below with your subdomain and `SERVER_IP` with the server's public IP.

## 1. Oracle Cloud console (once)

1. **Public IP.** An *ephemeral* IP can change if the instance is stopped and started. If you want
   the address to stay, reserve one (Networking → IP management → Reserved public IPs) and attach it
   to the instance's VNIC.
2. **Open ports 80 and 443.** Networking → Virtual cloud networks → your VCN → Security Lists (or the
   instance's Network Security Group) → Add ingress rules:
   - Source `0.0.0.0/0`, TCP, destination port `80`
   - Source `0.0.0.0/0`, TCP, destination port `443`
   - (optional, for HTTP/3) Source `0.0.0.0/0`, UDP, destination port `443`

## 2. DNS (once)

Add an **A record**: name `n8n`, value `SERVER_IP`. Check it from any computer:

```text
nslookup n8n.example.com
```

It must show `SERVER_IP` before you start Caddy, or the certificate request fails (Caddy retries by itself).

## 3. Install Docker (on the server)

```text
sudo apt update
sudo apt install -y docker.io docker-compose-v2 git
sudo usermod -aG docker $USER
exit
```

Log in again so the `docker` group applies, then check:

```text
docker compose version
```

## 4. Host firewall (on the server)

Oracle's Ubuntu images ship with iptables rules that end in a `REJECT`. Oracle advises against `ufw`
on these images; use iptables. Docker's published ports go through Docker's own rules, but opening the
ports in INPUT as well keeps things clear.

```text
sudo iptables -L INPUT --line-numbers
```

Find the line number of the `REJECT` rule (usually 5) and insert the new rules **above** it (use that number):

```text
sudo iptables -I INPUT 5 -p tcp -m state --state NEW --dport 80 -j ACCEPT
sudo iptables -I INPUT 5 -p tcp -m state --state NEW --dport 443 -j ACCEPT
sudo iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

## 5. Files and settings

```text
git clone https://github.com/Hellkiddo/ai-proofs.git ~/ai-proofs
cp -r ~/ai-proofs/n8n-live/server ~/n8n
cd ~/n8n
cp .env.example .env
sed -i "s/^N8N_ENCRYPTION_KEY=.*/N8N_ENCRYPTION_KEY=$(openssl rand -hex 32)/" .env
chmod 600 .env
nano .env
```

In `nano`, set `N8N_DOMAIN` and `ACME_EMAIL`, then save (Ctrl+O, Enter, Ctrl+X).
**Copy `.env` somewhere safe off the server** (a password manager): without `N8N_ENCRYPTION_KEY`
a backup cannot open the saved credentials.

## 6. Start

```text
cd ~/n8n
docker compose up -d
docker compose ps
docker compose logs --tail=50 caddy
```

Open `https://n8n.example.com` and create the owner account with a strong password.
The first certificate can take a minute.

## 7. Daily backup (02:30 Dhaka time)

```text
chmod +x ~/n8n/backup.sh
mkdir -p ~/n8n-backups
~/n8n/backup.sh
(crontab -l 2>/dev/null; echo "30 2 * * * $HOME/n8n/backup.sh >> $HOME/n8n-backups/backup.log 2>&1") | crontab -
crontab -l
```

The first run should print `backup ok`. n8n is stopped for a few seconds during the backup.
The backups stay on the same server: copy them off it too (for example with rclone to Google Drive).

## 8. Update n8n later

Change `N8N_VERSION` in `.env` after reading the release notes, then:

```text
cd ~/n8n
~/n8n/backup.sh
docker compose pull
docker compose up -d
```

## About CORS

n8n has no global CORS setting. Each public trigger in `../workflows` sets **Allowed Origins** to the
website that embeds it (`https://abdur-rashid.com` and `https://www.abdur-rashid.com`). Change it in
the trigger node if your site's address is different.
