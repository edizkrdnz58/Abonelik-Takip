# Abonelik Takip

Kişisel abonelikleri, faturaları ve taksitli ödemeleri takip etmek için geliştirilmiş sade ve çok kullanıcılı web uygulaması.

**Canlı Demo:** [aboneliktakip.app](https://aboneliktakip.app)

## Özellikler

- **Abonelik ve Taksit Takibi:** Aylık, yıllık, esnek aralıklı, tek seferlik veya belirli taksit sayısına sahip ödemeleri yönetme; taksitli ödemelerde kalan tutarı yıllık maliyete doğru yansıtma.
- **Özet, Ödeme Geçmişi ve Etkileşimli Grafik:** Aylık/yıllık toplam yükü, bu ay ödenenleri ve abonelik dağılımını masaüstü (hover) ve mobil (dokunma) etkileşimli SVG donut grafikle inceleme.
- **Takvim Görünümü ve `.ics` Aktarma:** Aylık takvim üzerinde yaklaşan/gecikmiş ödemeleri gün gün görme ve tek tıkla Apple/Google Takvim uyumlu `.ics` dosyası indirme.
- **Çoklu Bildirim Kanalları:** Site içi uyarı bandı, tarayıcı (masaüstü/PWA) bildirimi ve SMTP üzerinden otomatik e-posta hatırlatmaları.
- **Giriş ve Hesap Yönetimi:** E-posta + şifre veya **Google ile devam et** seçeneği, e-posta kodlu şifre sıfırlama, şifre değiştirme/belirleme, tüm cihazlardan çıkış yapma, **CSV / JSON** veri dışa aktarma ve kalıcı hesap silme.
- **PWA ve Koyu Temalar:** Ana ekrana eklenebilir yapı (`manifest.json`, özel ikonlar, çevrimdışı ekranı) ve 4 farklı koyu tema (`Gece Mavisi`, `Zümrüt Koyu`, `Koyu İndigo`, `Sıcak Antrasit`).
- **Güvenlik Katmanları:** `bcrypt` şifre özetleme, `SHA-256` oturum tokenları, `httpOnly` çerez, `CSP`/`HSTS`/`Permissions-Policy` başlıkları, yazma isteklerinde `Origin` (CSRF) kontrolü, hız sınırlaması ve CSV formül koruması.

## Teknolojiler

- **Backend:** Node.js, Express 5, SQLite (`better-sqlite3`), `bcryptjs`, `node-cron`, `nodemailer`
- **Frontend:** Vanilla HTML/CSS/JavaScript, SVG, PWA (Service Worker & Web Manifest)

## Kurulum

1. Bağımlılıkları yükleyin:
   ```bash
   npm install
   ```

2. Ortam değişkenlerini hazırlayın:
   ```bash
   cp .env.example .env
   ```
   E-posta bildirimleri ve şifre sıfırlama için `.env` içindeki `SMTP_*` alanlarını doldurun. İsteğe bağlı olarak **Google ile devam et** için `GOOGLE_CLIENT_ID` ve `GOOGLE_CLIENT_SECRET` alanlarını ekleyebilirsiniz.

3. Uygulamayı başlatın:
   ```bash
   npm start
   ```
   Varsayılan olarak `http://127.0.0.1:3000` adresinde çalışır.

## Dosya Yapısı

- `sunucu.js` – Express sunucusu, güvenlik başlıkları, API uç noktaları ve Google OAuth akışı
- `ortak.js` – Tarih, taksit, maliyet hesaplamaları, takvim olayları ve `.ics` üretimi
- `veritabani.js` – SQLite şeması ve şema güncellemeleri
- `kullanici.js` – Kimlik doğrulama, oturum yönetimi, şifre ve hesap işlemleri
- `bildirim.js` – SMTP e-posta gönderimi ve zamanlanmış bildirim mantığı
- `public/` – Arayüz ve PWA dosyaları (`index.html`, `login.html`, `gizlilik.html`, `offline.html`, `tema.css`, `manifest.json`, `sw.js`, uygulama ikonları)
