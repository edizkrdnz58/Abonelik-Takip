const express = require("express");
const cookieParser = require("cookie-parser");
const fs = require("fs");
const path = require("path");

const envDosya = path.join(__dirname, ".env");
if (fs.existsSync(envDosya)) {
  try {
    process.loadEnvFile(envDosya);
  } catch (e) {
    console.error(".env okunamadı:", e.message);
  }
}

const {
  listele, getir, ekle, guncelle, sil, govdeHazirla,
  odendiKaydet, odemeGeriAl, odemeGecmisiGetir,
  tarihGecerliMi, kalanGunHesapla, ozetHesapla,
  tamamlandiMi, kalanBorcHesapla, sonTaksitTarihi,
} = require("./ortak");
const {
  OTURUM_SURESI_MS, kayitOl, girisYap, oturumOlustur, oturumdanKullanici, oturumSil,
  sifreSifirlamaKoduOlustur, sifreSifirla,
  ayarGetir, ayarKaydet,
} = require("./kullanici");
const {
  baslat, kontrolEt, siteBildirimleriGetir, hepsiniOkunduYap,
  bildirimOkunduYap, bildirimleriSil, bildirimSil, emailYapilandirildiMi, postaAktariciGetir,
} = require("./bildirim");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const COOKIE = "oturum";

app.disable("x-powered-by");
app.set("trust proxy", 1);

function cerezAyarlari(req, maxAge = OTURUM_SURESI_MS) {
  const secure = Boolean(req.secure || process.env.NODE_ENV === "production");
  const ayar = { httpOnly: true, sameSite: "lax", secure };
  if (maxAge !== null) ayar.maxAge = maxAge;
  return ayar;
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.use(express.json());
app.use(cookieParser());

// Sayfa yüklenmeden önce sunucu tarafında oturum yönlendirmesi (ekran parlamasını önler)
app.get(["/", "/index.html"], (req, res, next) => {
  if (!oturumdanKullanici(req.cookies[COOKIE])) return res.redirect("/login.html");
  next();
});

app.get("/login.html", (req, res, next) => {
  if (oturumdanKullanici(req.cookies[COOKIE])) return res.redirect("/");
  next();
});

app.use(express.static(path.join(__dirname, "public")));

// Giriş yapmamış kullanıcıyı geri çevirir, yapmışsa req.kullanici'yı doldurur
function girisGerekli(req, res, next) {
  const kullanici = oturumdanKullanici(req.cookies[COOKIE]);
  if (!kullanici) return res.status(401).json({ hata: "Giriş yapmalısın." });
  req.kullanici = kullanici;
  next();
}

// --- Kullanıcı adresleri ---

const DENEME_PENCERE_MS = 15 * 60 * 1000;
const MAX_DENEME = 15;
const denemeler = new Map();

function hizSiniri(req, res, next) {
  const simdi = Date.now();
  const ip = req.ip || "bilinmeyen";
  const kayit = denemeler.get(ip);

  if (!kayit || simdi > kayit.bitis) {
    for (const [k, v] of denemeler) {
      if (simdi > v.bitis) denemeler.delete(k);
    }
    denemeler.set(ip, { sayi: 1, bitis: simdi + DENEME_PENCERE_MS });
    return next();
  }

  if (kayit.sayi >= MAX_DENEME) {
    return res.status(429).json({ hata: "Çok fazla deneme yaptınız, biraz sonra tekrar deneyin." });
  }

  kayit.sayi++;
  next();
}

app.post("/api/kayit", hizSiniri, (req, res) => {
  const { email, sifre } = req.body || {};
  const sonuc = kayitOl(email, sifre);
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });

  res.cookie(COOKIE, oturumOlustur(sonuc.id), cerezAyarlari(req)); // kayıttan sonra otomatik giriş
  res.status(201).json({ email: sonuc.email });
});

app.post("/api/giris", hizSiniri, (req, res) => {
  const { email, sifre } = req.body || {};
  const sonuc = girisYap(email, sifre);
  if (sonuc.hata) return res.status(401).json({ hata: sonuc.hata });

  res.cookie(COOKIE, oturumOlustur(sonuc.id), cerezAyarlari(req));
  res.json({ email: sonuc.email });
});

app.post("/api/cikis", (req, res) => {
  oturumSil(req.cookies[COOKIE]);
  res.clearCookie(COOKIE, cerezAyarlari(req, null));
  res.json({ tamam: true });
});

app.post("/api/sifre-sifirla/istek", hizSiniri, async (req, res) => {
  if (!emailYapilandirildiMi()) {
    return res.status(503).json({ hata: "E-posta servisi ayarlanmadığı için şifre sıfırlama kullanılamıyor." });
  }

  const { email } = req.body || {};
  const sonuc = sifreSifirlamaKoduOlustur(email);
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });

  if (!sonuc.kullaniciYok) {
    try {
      const posta = postaAktariciGetir();
      await posta.transporter.sendMail({
        from: posta.from,
        to: sonuc.email,
        subject: "Abonelik Takip - Şifre Sıfırlama Kodu",
        text: `Şifre sıfırlama kodunuz: ${sonuc.kod}\n\nBu kod 15 dakika boyunca geçerlidir. İsteği siz yapmadıysanız bu e-postayı yok sayabilirsiniz.`,
      });
    } catch (e) {
      console.error("Şifre sıfırlama e-postası gönderilemedi:", e.message);
      return res.status(500).json({ hata: "E-posta gönderilemedi, lütfen daha sonra tekrar deneyin." });
    }
  }

  res.json({ tamam: true, mesaj: "Bu e-posta kayıtlıysa 6 haneli sıfırlama kodu gönderildi." });
});

app.post("/api/sifre-sifirla/onay", hizSiniri, (req, res) => {
  const { email, kod, yeniSifre } = req.body || {};
  const sonuc = sifreSifirla(email, kod, yeniSifre);
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });

  res.cookie(COOKIE, oturumOlustur(sonuc.id), cerezAyarlari(req));
  res.json({ email: sonuc.email });
});

app.get("/api/ben", girisGerekli, (req, res) => {
  res.json({ email: req.kullanici.email });
});

app.get("/api/ayarlar", girisGerekli, (req, res) => {
  res.json({ ...ayarGetir(req.kullanici.id), emailHazir: emailYapilandirildiMi() });
});

async function guvenliKontrolEt() {
  try {
    await kontrolEt();
  } catch (e) {
    console.error("Bildirim kontrolü hatası:", e);
  }
}

app.put("/api/ayarlar", girisGerekli, async (req, res) => {
  const sonuc = ayarKaydet(req.kullanici.id, req.body || {});
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });

  // Kanal yeni açıldıysa bildirim ertesi sabahı beklemesin
  await guvenliKontrolEt();
  res.json({ ...sonuc, emailHazir: emailYapilandirildiMi() });
});

app.get("/api/bildirimler", girisGerekli, (req, res) => {
  res.json(siteBildirimleriGetir(req.kullanici.id));
});

app.post("/api/bildirimler/okundu", girisGerekli, (req, res) => {
  hepsiniOkunduYap(req.kullanici.id);
  res.json({ tamam: true });
});

app.post("/api/bildirimler/:id/okundu", girisGerekli, (req, res) => {
  if (!bildirimOkunduYap(Number(req.params.id), req.kullanici.id)) {
    return res.status(404).json({ hata: "Bildirim bulunamadı." });
  }
  res.json({ tamam: true });
});

app.delete("/api/bildirimler", girisGerekli, (req, res) => {
  bildirimleriSil(req.kullanici.id);
  res.json({ tamam: true });
});

app.delete("/api/bildirimler/:id", girisGerekli, (req, res) => {
  if (!bildirimSil(Number(req.params.id), req.kullanici.id)) {
    return res.status(404).json({ hata: "Bildirim bulunamadı." });
  }
  res.json({ silindi: true });
});

// --- Abonelik adresleri (hepsi giriş ister) ---

app.use("/api/abonelikler", girisGerekli);
app.use("/api/ozet", girisGerekli);
app.use("/api/odeme-gecmisi", girisGerekli);

app.get("/api/abonelikler", (req, res) => {
  const liste = listele(req.kullanici.id)
    .map((a) => {
      const tamamlandi = tamamlandiMi(a);
      return {
        ...a,
        tamamlandi,
        kalanGun: kalanGunHesapla(a.sonrakiOdeme),
        kalanBorc: kalanBorcHesapla(a),
        sonTaksitTarihi: sonTaksitTarihi(a),
      };
    })
    .sort((a, b) => a.kalanGun - b.kalanGun);

  res.json(liste);
});

app.post("/api/abonelikler", async (req, res) => {
  const { veri, hata } = govdeHazirla(req.body || {});
  if (hata) return res.status(400).json({ hata });

  const kayit = ekle(req.kullanici.id, veri);
  await guvenliKontrolEt();
  res.status(201).json(kayit);
});

app.put("/api/abonelikler/:id", async (req, res) => {
  const kid = req.kullanici.id;
  const id = Number(req.params.id);
  const a = getir(id, kid);
  if (!a) return res.status(404).json({ hata: "Kayıt bulunamadı." });

  const { veri, hata } = govdeHazirla(req.body || {});
  if (hata) return res.status(400).json({ hata });

  const odemeGunu =
    a.sonrakiOdeme !== veri.sonrakiOdeme
      ? Number(veri.sonrakiOdeme.split("-")[2])
      : a.odemeGunu;

  const kayit = guncelle(id, kid, veri, odemeGunu);
  await guvenliKontrolEt();
  res.json(kayit);
});

app.post("/api/abonelikler/:id/odendi", async (req, res) => {
  const sonuc = odendiKaydet(Number(req.params.id), req.kullanici.id);
  if (!sonuc) return res.status(404).json({ hata: "Kayıt bulunamadı." });
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });

  await guvenliKontrolEt();
  res.json(sonuc);
});

app.post("/api/abonelikler/:id/geri-al", async (req, res) => {
  const { sonrakiOdeme, gecmisId } = req.body || {};
  if (!tarihGecerliMi(sonrakiOdeme)) {
    return res.status(400).json({ hata: "Geçersiz ödeme tarihi." });
  }

  const kayit = odemeGeriAl(Number(req.params.id), req.kullanici.id, { sonrakiOdeme, gecmisId });
  if (!kayit) return res.status(404).json({ hata: "Abonelik bulunamadı." });

  await guvenliKontrolEt();
  res.json(kayit);
});

app.delete("/api/abonelikler/:id", (req, res) => {
  if (!sil(Number(req.params.id), req.kullanici.id)) {
    return res.status(404).json({ hata: "Abonelik bulunamadı." });
  }
  res.json({ silindi: true });
});

app.get("/api/ozet", (req, res) => {
  res.json(ozetHesapla(listele(req.kullanici.id)));
});

app.get("/api/odeme-gecmisi", (req, res) => {
  res.json(odemeGecmisiGetir(req.kullanici.id));
});

app.use("/api", (req, res) => {
  res.status(404).json({ hata: "API ucu bulunamadı. Sunucu yeniden başlatılmalı olabilir." });
});

app.listen(PORT, () => {
  console.log(`Sunucu çalışıyor: http://localhost:${PORT}`);
  baslat();
});