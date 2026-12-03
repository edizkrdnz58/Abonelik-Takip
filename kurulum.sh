#!/usr/bin/env bash
set -euo pipefail

DOMAIN="aboneliktakip.app"
KULLANICI="$(id -un)"
EV="$HOME"
UYGULAMA_DIZIN="$EV/abonelik-takip"
VERI_DIZIN="$EV/veri"

echo "==> [1/5] Sistem paketleri ve guvenlik araclari kuruluyor..."
sudo timedatectl set-timezone Europe/Istanbul || true
sudo apt-get update -y
sudo apt-get install -y curl ca-certificates gnupg build-essential python3 debian-keyring debian-archive-keyring apt-transport-https fail2ban

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt 22 ]; then
  echo "==> [2/5] Node.js 22 LTS kuruluyor..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "==> [2/5] Node.js zaten kurulu: $(node -v)"
fi

echo "==> [3/5] Uygulama bagimliliklari kuruluyor..."
mkdir -p "$VERI_DIZIN"
cd "$UYGULAMA_DIZIN"
npm install --omit=dev --no-audit --no-fund
rm -f "$EV/abonelik-paket.tar.gz"

echo "==> [4/5] Systemd servisi ayarlaniyor (7/24 calisma ve otomatik baslatma)..."
sudo tee /etc/systemd/system/abonelik.service >/dev/null <<EOF
[Unit]
Description=Abonelik Takip Web Sunucusu
After=network.target

[Service]
Type=simple
User=$KULLANICI
WorkingDirectory=$UYGULAMA_DIZIN
Environment=NODE_ENV=production
Environment=TZ=Europe/Istanbul
Environment=PORT=3000
Environment=DB_YOLU=$VERI_DIZIN/abonelik.db
ExecStart=/usr/bin/node $UYGULAMA_DIZIN/sunucu.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable abonelik
sudo systemctl restart abonelik

echo "==> [5/5] Caddy (ucretsiz otomatik HTTPS) kuruluyor..."
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi

sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:3000
}

www.$DOMAIN {
    redir https://$DOMAIN{uri} permanent
}
EOF

sudo systemctl enable caddy
sudo systemctl restart caddy

echo ""
echo "===================================================="
echo " KURULUM TAMAMLANDI!"
echo " Site adresi: https://$DOMAIN"
echo " Servis durumu: $(sudo systemctl is-active abonelik)"
echo "===================================================="
