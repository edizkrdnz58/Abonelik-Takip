# Abonelik Takip

Kişisel abonelikleri, faturaları ve taksitli ödemeleri takip etmek için geliştirilmiş sade ve çok kullanıcılı web uygulaması.

**Canlı Demo:** [aboneliktakip.app](https://aboneliktakip.app)

## Özellikler

- **Abonelik ve Taksit Takibi:** Aylık, yıllık, tek seferlik veya belirli taksit sayısına sahip ödemeleri yönetme; taksitli ödemelerde kalan tutarı yıllık maliyete doğru yansıtma.
- **Ödeme Geçmişi ve Özet:** Aylık/yıllık toplam yükü, bu ay ödenenleri ve yaklaşan ödemeleri takip etme.
- **Etkileşimli Dağılım Grafiği:** Harici kütüphane kullanmadan yazılmış, masaüstü (hover) ve mobil (dokunma) etkileşimli SVG donut grafik.
- **Çoklu Bildirim Kanalları:** Site içi uyarı bandı, tarayıcı (masaüstü) bildirimi ve SMTP üzerinden otomatik e-posta hatırlatmaları.
- **Kullanıcı Sistemi:** Kayıt olma, giriş yapma ve e-posta kodlu şifre sıfırlama.
- **Koyu Temalar:** 4 farklı koyu tema seçeneği (`Gece Mavisi`, `Zümrüt Koyu`, `Koyu İndigo`, `Sıcak Antrasit`).

## Teknolojiler

- **Backend:** Node.js, Express 5, SQLite (`better-sqlite3`), `bcryptjs`, `node-cron`, `nodemailer`
- **Frontend:** Vanilla HTML/CSS/JavaScript, SVG

## Kurulum

1. Bağımlılıkları yükleyin:
   ```bash
   npm install
   ```

2. Ortam değişkenlerini hazırlayın:
   ```bash
   cp .env.example .env
   ```
   E-posta bildirimleri ve şifre sıfırlama için `.env` içindeki `SMTP_*` alanlarını doldurun.

3. Uygulamayı başlatın:
   ```bash
   npm start
   ```
   Varsayılan olarak `http://localhost:3000` adresinde çalışır.

## Dosya Yapısı

- `sunucu.js` – Express sunucusu, API uç noktaları ve zamanlanmış bildirimler
- `ortak.js` – Tarih, ödeme ve yıllık maliyet hesaplama yardımcıları
- `veritabani.js` – SQLite şeması ve bağlantı ayarları
- `kullanici.js` – Kimlik doğrulama ve oturum yönetimi
- `bildirim.js` – SMTP e-posta gönderimi ve bildirim mantığı
- `public/` – Arayüz sayfaları (`index.html`, `login.html`, `tema.css`)
