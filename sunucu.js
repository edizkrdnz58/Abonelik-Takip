const express = require("express");
const cookieParser = require("cookie-parser");
const crypto = require("crypto");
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
  listele, getir, ekle, guncelle, sil, govdeHazirla, durdur, devamEttir,
  odendiKaydet, odemeGeriAl, odemeGecmisiGetir,
  tarihGecerliMi, kalanGunHesapla, ozetHesapla,
  tamamlandiMi, kalanBorcHesapla, sonTaksitTarihi,
  aylikTakvimOlaylari, icsOlustur,
} = require("./ortak");
const {
  OTURUM_SURESI_MS, kayitOl, girisYap, googleIleGiris, oturumOlustur, oturumdanKullanici, oturumSil,
  sifreSifirlamaKoduOlustur, sifreSifirla,
  ayarGetir, ayarKaydet,
  kullaniciProfilGetir, sifreDegistir, tumOturumlariSil, hesapSil,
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
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  );
  if (req.secure || process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

app.use(express.json({ limit: "16kb" }));
app.use(cookieParser());

// API yanıtlarını önbelleğe alma ve yazma isteklerinde kaynak (CSRF) kontrolü yap
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const kaynak = req.get("origin") || req.get("referer");
    if (kaynak) {
      try {
        if (new URL(kaynak).host !== req.get("host")) {
          return res.status(403).json({ hata: "Geçersiz istek kaynağı." });
        }
      } catch {
        return res.status(403).json({ hata: "Geçersiz istek kaynağı." });
      }
    }
  }
  next();
});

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

const OAUTH_STATE_COOKIE = "oauth_state";

function googleYapilandirildiMi() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function googleCallbackUrl(req) {
  if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
  return `${req.protocol}://${req.get("host")}/api/auth/google/callback`;
}

function guvenliEsitMi(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

app.get("/api/auth/durum", (req, res) => {
  res.json({ google: googleYapilandirildiMi() });
});

app.get("/api/auth/google", (req, res) => {
  if (!googleYapilandirildiMi()) {
    return res.redirect("/login.html?hata=google_kapali");
  }
  const state = crypto.randomBytes(24).toString("hex");
  res.cookie(OAUTH_STATE_COOKIE, state, cerezAyarlari(req, 10 * 60 * 1000));

  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: googleCallbackUrl(req),
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

app.get("/api/auth/google/callback", async (req, res) => {
  const kayitliState = req.cookies[OAUTH_STATE_COOKIE];
  res.clearCookie(OAUTH_STATE_COOKIE, cerezAyarlari(req, null));

  const { code, state, error } = req.query || {};
  if (error || typeof code !== "string" || !guvenliEsitMi(state, kayitliState)) {
    return res.redirect("/login.html?hata=google_iptal");
  }
  if (!googleYapilandirildiMi()) {
    return res.redirect("/login.html?hata=google_kapali");
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: googleCallbackUrl(req),
        grant_type: "authorization_code",
      }),
    });
    const tokenVeri = await tokenRes.json();
    if (!tokenRes.ok || !tokenVeri.access_token) {
      throw new Error(tokenVeri.error_description || tokenVeri.error || "Token alınamadı.");
    }

    const profilRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenVeri.access_token}` },
    });
    const profil = await profilRes.json();
    if (!profilRes.ok || !profil.sub || !profil.email || !profil.email_verified) {
      throw new Error("Doğrulanmış Google e-postası alınamadı.");
    }

    const sonuc = googleIleGiris({ googleId: String(profil.sub), email: String(profil.email) });
    if (sonuc.hata) throw new Error(sonuc.hata);

    res.cookie(COOKIE, oturumOlustur(sonuc.id), cerezAyarlari(req));
    res.redirect("/");
  } catch (e) {
    console.error("Google giriş hatası:", e.message);
    res.redirect("/login.html?hata=google_hata");
  }
});

app.post("/api/cikis", (req, res) => {
  oturumSil(req.cookies[COOKIE]);
  res.clearCookie(COOKIE, cerezAyarlari(req, null));
  res.json({ tamam: true });
});

const SIFIRLAMA_BEKLEME_MS = 60 * 1000;
const sifirlamaBekleme = new Map();

app.post("/api/sifre-sifirla/istek", hizSiniri, async (req, res) => {
  if (!emailYapilandirildiMi()) {
    return res.status(503).json({ hata: "E-posta servisi ayarlanmadığı için şifre sıfırlama kullanılamıyor." });
  }

  const { email } = req.body || {};
  const temizEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const simdi = Date.now();
  for (const [k, bitis] of sifirlamaBekleme) {
    if (simdi >= bitis) sifirlamaBekleme.delete(k);
  }
  if (temizEmail && (sifirlamaBekleme.get(temizEmail) || 0) > simdi) {
    return res.status(429).json({ hata: "Yeni kod istemek için lütfen 1 dakika bekleyin." });
  }

  const sonuc = sifreSifirlamaKoduOlustur(email);
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });
  sifirlamaBekleme.set(temizEmail, simdi + SIFIRLAMA_BEKLEME_MS);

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

function csvHucre(deger) {
  if (deger === null || deger === undefined) return "";
  let metin = String(deger);
  // Excel/Sheets formül enjeksiyonuna karşı tehlikeli başlangıç karakterlerini etkisizleştir
  if (/^[=+\-@\t\r]/.test(metin)) metin = `'${metin}`;
  if (/[;"\n\r]/.test(metin)) {
    return `"${metin.replace(/"/g, '""')}"`;
  }
  return metin;
}

app.get("/api/ben", girisGerekli, (req, res) => {
  res.json(
    kullaniciProfilGetir(req.kullanici.id) || {
      email: req.kullanici.email,
      sifreVar: false,
      googleBagli: false,
    }
  );
});

app.post("/api/hesap/sifre", girisGerekli, hizSiniri, (req, res) => {
  const sonuc = sifreDegistir(req.kullanici.id, req.cookies[COOKIE], req.body || {});
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });
  res.json({ tamam: true });
});

app.post("/api/hesap/tum-cikis", girisGerekli, (req, res) => {
  tumOturumlariSil(req.kullanici.id);
  res.clearCookie(COOKIE, cerezAyarlari(req, null));
  res.json({ tamam: true });
});

app.delete("/api/hesap", girisGerekli, hizSiniri, (req, res) => {
  const sonuc = hesapSil(req.kullanici.id, req.body || {});
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });
  res.clearCookie(COOKIE, cerezAyarlari(req, null));
  res.json({ tamam: true });
});

app.get("/api/disa-aktar", girisGerekli, (req, res) => {
  const format = req.query.format === "json" ? "json" : "csv";
  const abonelikler = listele(req.kullanici.id);
  const odemeGecmisi = odemeGecmisiGetir(req.kullanici.id);

  if (format === "json") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="abonelik-takip-yedek.json"');
    return res.send(
      JSON.stringify(
        {
          aktarimTarihi: new Date().toISOString(),
          email: req.kullanici.email,
          abonelikler,
          odemeGecmisi: odemeGecmisi.kayitlar,
        },
        null,
        2
      )
    );
  }

  const baslik = [
    "Tür",
    "Ad",
    "Tutar (TL)",
    "Periyot",
    "Aralık",
    "Yön",
    "Sonraki Ödeme",
    "Taksit Sayısı",
    "Ödenen Taksit",
    "Toplam Tutar (TL)",
  ].join(";");
  const satirlar = abonelikler.map((a) =>
    [
      a.tur || "abonelik",
      a.isim,
      a.tutar,
      a.periyot,
      a.periyotAraligi || 1,
      a.periyotYonu || "aralik",
      a.sonrakiOdeme,
      a.taksitSayisi ?? "",
      a.odenenTaksit ?? 0,
      a.toplamTutar ?? "",
    ]
      .map(csvHucre)
      .join(";")
  );

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="abonelikler.csv"');
  res.send("\uFEFF" + [baslik, ...satirlar].join("\r\n"));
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

app.post("/api/abonelikler/:id/durdur", (req, res) => {
  const sonuc = durdur(Number(req.params.id), req.kullanici.id);
  if (!sonuc) return res.status(404).json({ hata: "Kayıt bulunamadı." });
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });
  res.json(sonuc.abonelik);
});

app.post("/api/abonelikler/:id/devam", async (req, res) => {
  const sonuc = devamEttir(Number(req.params.id), req.kullanici.id);
  if (!sonuc) return res.status(404).json({ hata: "Kayıt bulunamadı." });
  if (sonuc.hata) return res.status(400).json({ hata: sonuc.hata });
  await guvenliKontrolEt();
  res.json(sonuc.abonelik);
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

app.get("/api/takvim", girisGerekli, (req, res) => {
  const simdi = new Date();
  const yil = req.query.yil !== undefined ? Number(req.query.yil) : simdi.getFullYear();
  const ay = req.query.ay !== undefined ? Number(req.query.ay) : simdi.getMonth() + 1;
  if (!Number.isInteger(yil) || yil < 2000 || yil > 2100 || !Number.isInteger(ay) || ay < 1 || ay > 12) {
    return res.status(400).json({ hata: "Geçersiz yıl veya ay parametresi." });
  }
  res.json({ yil, ay, olaylar: aylikTakvimOlaylari(listele(req.kullanici.id), yil, ay) });
});

app.get("/api/takvim.ics", girisGerekli, (req, res) => {
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="abonelik-takip.ics"');
  res.send(icsOlustur(listele(req.kullanici.id)));
});

app.use("/api", (req, res) => {
  res.status(404).json({ hata: "API ucu bulunamadı. Sunucu yeniden başlatılmalı olabilir." });
});

const HOST = process.env.HOST || "127.0.0.1";
app.listen(PORT, HOST, () => {
  console.log(`Sunucu çalışıyor: http://${HOST}:${PORT}`);
  baslat();
});