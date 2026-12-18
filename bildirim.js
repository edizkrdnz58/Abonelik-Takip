const cron = require("node-cron");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");
const db = require("./veritabani");
const { kalanGunHesapla, tarihiMetneCevir } = require("./ortak");

function para(sayi) {
  return sayi.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function smtpBilgisi() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  const port = Number(SMTP_PORT) || 587;
  return {
    host: SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    from: SMTP_FROM || SMTP_USER,
  };
}

function emailYapilandirildiMi() {
  return smtpBilgisi() !== null;
}

let postaAktarici = null;
function postaAktariciGetir() {
  const cfg = smtpBilgisi();
  if (!cfg) return null;
  if (!postaAktarici) {
    postaAktarici = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: cfg.auth,
    });
  }
  return { transporter: postaAktarici, from: cfg.from };
}

// Her kanal iki şey bilir: bu kullanıcı için açık mı, ve mesajı nasıl gönderirim.
// Telegram sonraki adımlarda buraya eklenecek.
const KANALLAR = {
  konsol: {
    aktifMi: () => true,
    async gonder(kullanici, mesaj) {
      console.log(`[BİLDİRİM → ${kullanici.email}] ${mesaj}`);
    },
  },
  site: {
    aktifMi: (kullanici) => kullanici.siteBildirim === 1,
    async gonder(kullanici, mesaj) {
      db.prepare("INSERT INTO site_bildirimleri (kullanici_id, mesaj) VALUES (?, ?)")
        .run(kullanici.id, mesaj);
    },
  },
  email: {
    aktifMi: (kullanici) => kullanici.emailBildirim === 1 && emailYapilandirildiMi(),
    async gonder(kullanici, mesaj, abonelik) {
      const posta = postaAktariciGetir();
      if (!posta) throw new Error("SMTP ayarlı değil.");
      await posta.transporter.sendMail({
        from: posta.from,
        to: kullanici.email,
        subject: `Abonelik Takip: ${abonelik.isim}`,
        text: `${mesaj}\n\nAbonelik: ${abonelik.isim}\nSonraki ödeme: ${abonelik.sonrakiOdeme}`,
      });
    },
  },
};

function mesajOlustur(a, kalan) {
  const tutar = `${para(a.tutar)} TL`;
  const ad = a.taksitSayisi > 1 ? `${a.isim} (${a.odenenTaksit + 1}/${a.taksitSayisi}. taksit)` : a.isim;
  if (kalan < 0) return `GECİKMİŞ: ${ad} (${tutar}) ödemesi ${Math.abs(kalan)} gün önce bitti.`;
  if (kalan === 0) return `BUGÜN: ${ad} (${tutar}) ödemesi bugün.`;
  return `Yaklaşıyor: ${ad} (${tutar}) ödemesine ${kalan} gün kaldı.`;
}

let calisiyor = false; // aynı anda iki kontrol çalışıp çift bildirim üretmesin
let tekrarGerekli = false; // çalışma sırasında yeni istek gelirse bitince bir tur daha çalışsın

async function tekTurKontrolEt() {
  const kullanicilar = db
    .prepare(
      "SELECT id, email, uyari_gunu AS uyariGunu, site_bildirim AS siteBildirim, email_bildirim AS emailBildirim FROM kullanicilar"
    )
    .all();
  const abonelikSorgu = db.prepare(`
    SELECT id, isim, tutar, sonraki_odeme AS sonrakiOdeme,
           taksit_sayisi AS taksitSayisi, odenen_taksit AS odenenTaksit
    FROM abonelikler
    WHERE kullanici_id = ?
      AND durduruldu = 0
      AND NOT (tur = 'odeme' AND taksit_sayisi IS NOT NULL AND odenen_taksit >= taksit_sayisi)
  `);
  const daGonderildi = db.prepare(
    "SELECT 1 FROM bildirimler WHERE abonelik_id = ? AND sonraki_odeme = ? AND tur = ? AND kanal = ?"
  );
  const kayitEkle = db.prepare(
    "INSERT OR IGNORE INTO bildirimler (abonelik_id, sonraki_odeme, tur, kanal) VALUES (?, ?, ?, ?)"
  );

  let gonderilen = 0;

  for (const k of kullanicilar) {
    for (const a of abonelikSorgu.all(k.id)) {
      const kalan = kalanGunHesapla(a.sonrakiOdeme);
      const tur = kalan < 0 ? "gecikmis" : kalan <= k.uyariGunu ? "yaklasan" : null;
      if (!tur) continue;

      for (const [kanalAdi, kanal] of Object.entries(KANALLAR)) {
        if (!kanal.aktifMi(k)) continue;
        if (daGonderildi.get(a.id, a.sonrakiOdeme, tur, kanalAdi)) continue;

        try {
          await kanal.gonder(k, mesajOlustur(a, kalan), a);
          // Kaydı gönderim BAŞARILI olduktan sonra yazıyoruz: başarısızsa tekrar denenir
          kayitEkle.run(a.id, a.sonrakiOdeme, tur, kanalAdi);
          gonderilen++;
        } catch (e) {
          console.error(`Bildirim gönderilemedi (${kanalAdi}, ${k.email}):`, e.message);
        }
      }
    }
  }

  // 30 günden eski okunmuş site içi bildirimleri temizle
  db.prepare("DELETE FROM site_bildirimleri WHERE okundu = 1 AND olusturma < datetime('now', '-30 days')").run();

  return gonderilen;
}

async function kontrolEt() {
  if (calisiyor) {
    tekrarGerekli = true;
    return 0;
  }
  calisiyor = true;

  try {
    let toplam = 0;
    do {
      tekrarGerekli = false;
      toplam += await tekTurKontrolEt();
    } while (tekrarGerekli);
    return toplam;
  } finally {
    calisiyor = false;
  }
}

// --- Site içi bildirimlerin okunması ---

function siteBildirimleriGetir(kullaniciId) {
  const bildirimler = db
    .prepare("SELECT id, mesaj, okundu, olusturma FROM site_bildirimleri WHERE kullanici_id = ? ORDER BY id DESC LIMIT 20")
    .all(kullaniciId)
    .map((b) => ({ ...b, okundu: b.okundu === 1 }));

  const okunmamis = db
    .prepare("SELECT COUNT(*) AS n FROM site_bildirimleri WHERE kullanici_id = ? AND okundu = 0")
    .get(kullaniciId).n;

  return { bildirimler, okunmamis };
}

function hepsiniOkunduYap(kullaniciId) {
  db.prepare("UPDATE site_bildirimleri SET okundu = 1 WHERE kullanici_id = ? AND okundu = 0").run(kullaniciId);
}

function bildirimOkunduYap(id, kullaniciId) {
  return db
    .prepare("UPDATE site_bildirimleri SET okundu = 1 WHERE id = ? AND kullanici_id = ?")
    .run(id, kullaniciId).changes > 0;
}

function bildirimleriSil(kullaniciId) {
  return db.prepare("DELETE FROM site_bildirimleri WHERE kullanici_id = ?").run(kullaniciId).changes;
}

function bildirimSil(id, kullaniciId) {
  return db
    .prepare("DELETE FROM site_bildirimleri WHERE id = ? AND kullanici_id = ?")
    .run(id, kullaniciId).changes > 0;
}

async function veritabaniYedekle() {
  if (!db.dosyaYolu || db.dosyaYolu === ":memory:") return;
  const klasor = path.join(path.dirname(db.dosyaYolu), "otomatik-yedek");
  fs.mkdirSync(klasor, { recursive: true });

  const bugunAd = `abonelik-${tarihiMetneCevir(new Date())}.db`;
  const hedef = path.join(klasor, bugunAd);
  if (!fs.existsSync(hedef)) {
    await db.backup(hedef);
  }

  // En yeni 7 günlük yedeği tut, daha eskilerini sil
  const dosyalar = fs.readdirSync(klasor)
    .filter((ad) => /^abonelik-\d{4}-\d{2}-\d{2}\.db$/.test(ad))
    .sort()
    .reverse();
  for (const eski of dosyalar.slice(7)) {
    try {
      fs.unlinkSync(path.join(klasor, eski));
    } catch {
      // silinemeyen eski yedek akışı durdurmasın
    }
  }
}

function baslat() {
  const calistir = () => {
    kontrolEt().catch((e) => console.error("Bildirim kontrolü hatası:", e));
    veritabaniYedekle().catch((e) => console.error("Yedekleme hatası:", e));
  };

  calistir(); // açılışta bir kez: sunucu 09:00'da kapalıysa kaçan bildirimler yakalanır
  cron.schedule("0 9 * * *", calistir, { timezone: "Europe/Istanbul" });
  console.log("Bildirim ve günlük yedek zamanlayıcısı başladı (açılışta ve her gün 09:00).");
}

module.exports = {
  baslat, kontrolEt, veritabaniYedekle, siteBildirimleriGetir, hepsiniOkunduYap,
  bildirimOkunduYap, bildirimleriSil, bildirimSil, emailYapilandirildiMi, postaAktariciGetir,
};