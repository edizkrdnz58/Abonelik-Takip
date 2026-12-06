const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const db = require("./veritabani");

const OTURUM_SURESI_MS = 30 * 24 * 60 * 60 * 1000; // 30 gün
const SIFIRLAMA_SURESI_MS = 15 * 60 * 1000; // 15 dakika
const MAX_SIFIRLAMA_DENEME = 5;

function sifreHatasi(sifre) {
  if (typeof sifre !== "string" || sifre.length < 8) return "Şifre en az 8 karakter olmalı.";
  if (sifre.length > 72) return "Şifre en fazla 72 karakter olabilir.";
  return null;
}

// Veritabanında tokenın kendisini değil özetini saklıyoruz
function ozet(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function emailGecerliMi(email) {
  return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function kayitOl(email, sifre) {
  if (!emailGecerliMi(email)) return { hata: "Geçerli bir e-posta girin." };
  const sHata = sifreHatasi(sifre);
  if (sHata) return { hata: sHata };

  email = email.trim().toLowerCase();
  if (db.prepare("SELECT 1 FROM kullanicilar WHERE email = ?").get(email)) {
    return { hata: "Bu e-posta zaten kayıtlı." };
  }

  const hash = bcrypt.hashSync(sifre, 10);

  const islem = db.transaction(() => {
    const ilkKullanici = db.prepare("SELECT COUNT(*) AS n FROM kullanicilar").get().n === 0;
    const id = Number(
      db.prepare("INSERT INTO kullanicilar (email, sifre_hash) VALUES (?, ?)").run(email, hash).lastInsertRowid
    );
    // Sahibi olmayan eski kayıtları ilk kullanıcıya devret
    if (ilkKullanici) {
      db.prepare("UPDATE abonelikler SET kullanici_id = ? WHERE kullanici_id IS NULL").run(id);
    }
    return id;
  });

  return { id: islem(), email };
}

function girisYap(email, sifre) {
  const hataMesaji = { hata: "E-posta veya şifre hatalı." }; // hangisinin yanlış olduğunu söylemiyoruz
  if (typeof email !== "string" || typeof sifre !== "string") return hataMesaji;

  const k = db.prepare("SELECT id, email, sifre_hash FROM kullanicilar WHERE email = ?")
    .get(email.trim().toLowerCase());
  if (!k || !k.sifre_hash || !bcrypt.compareSync(sifre, k.sifre_hash)) return hataMesaji;

  return { id: k.id, email: k.email };
}

function googleIleGiris({ googleId, email }) {
  if (!googleId || !emailGecerliMi(email)) {
    return { hata: "Google hesap bilgisi doğrulanamadı." };
  }
  const temizEmail = email.trim().toLowerCase();

  const googleKullanici = db.prepare("SELECT id, email FROM kullanicilar WHERE google_id = ?").get(googleId);
  if (googleKullanici) return { id: googleKullanici.id, email: googleKullanici.email };

  const mevcut = db.prepare("SELECT id, email FROM kullanicilar WHERE email = ?").get(temizEmail);
  if (mevcut) {
    db.prepare("UPDATE kullanicilar SET google_id = ? WHERE id = ?").run(googleId, mevcut.id);
    return { id: mevcut.id, email: mevcut.email };
  }

  const islem = db.transaction(() => {
    const ilkKullanici = db.prepare("SELECT COUNT(*) AS n FROM kullanicilar").get().n === 0;
    const id = Number(
      db.prepare("INSERT INTO kullanicilar (email, sifre_hash, google_id) VALUES (?, NULL, ?)").run(temizEmail, googleId).lastInsertRowid
    );
    if (ilkKullanici) {
      db.prepare("UPDATE abonelikler SET kullanici_id = ? WHERE kullanici_id IS NULL").run(id);
    }
    return id;
  });

  return { id: islem(), email: temizEmail };
}

function oturumOlustur(kullaniciId) {
  db.prepare("DELETE FROM oturumlar WHERE bitis < ?").run(Date.now()); // süresi dolanları temizle

  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO oturumlar (token, kullanici_id, bitis) VALUES (?, ?, ?)")
    .run(ozet(token), kullaniciId, Date.now() + OTURUM_SURESI_MS);
  return token;
}

function oturumdanKullanici(token) {
  if (typeof token !== "string") return null;
  return db.prepare(`
    SELECT k.id, k.email
    FROM oturumlar o JOIN kullanicilar k ON k.id = o.kullanici_id
    WHERE o.token = ? AND o.bitis > ?
  `).get(ozet(token), Date.now()) || null;
}

function oturumSil(token) {
  if (typeof token === "string") {
    db.prepare("DELETE FROM oturumlar WHERE token = ?").run(ozet(token));
  }
}

function sifreSifirlamaKoduOlustur(email) {
  if (!emailGecerliMi(email)) return { hata: "Geçerli bir e-posta girin." };
  db.prepare("DELETE FROM sifre_sifirlama WHERE bitis < ?").run(Date.now());

  const k = db.prepare("SELECT id, email FROM kullanicilar WHERE email = ?").get(email.trim().toLowerCase());
  if (!k) return { kullaniciYok: true };

  const kod = String(crypto.randomInt(100000, 1000000));
  db.prepare(`
    INSERT INTO sifre_sifirlama (kullanici_id, kod_hash, bitis, deneme)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(kullanici_id) DO UPDATE SET
      kod_hash = excluded.kod_hash,
      bitis = excluded.bitis,
      deneme = 0
  `).run(k.id, ozet(kod), Date.now() + SIFIRLAMA_SURESI_MS);

  return { email: k.email, kod };
}

function sifreSifirla(email, kod, yeniSifre) {
  if (!emailGecerliMi(email)) return { hata: "Geçerli bir e-posta girin." };
  if (typeof kod !== "string" || !/^\d{6}$/.test(kod.trim())) {
    return { hata: "6 haneli sıfırlama kodunu girin." };
  }
  const sHata = sifreHatasi(yeniSifre);
  if (sHata) return { hata: sHata };

  const gecersiz = { hata: "Sıfırlama kodu geçersiz veya süresi dolmuş." };
  const kayit = db.prepare(`
    SELECT k.id, k.email, s.kod_hash AS kodHash, s.bitis, s.deneme
    FROM kullanicilar k
    JOIN sifre_sifirlama s ON s.kullanici_id = k.id
    WHERE k.email = ?
  `).get(email.trim().toLowerCase());

  if (!kayit) return gecersiz;
  if (kayit.bitis < Date.now()) {
    db.prepare("DELETE FROM sifre_sifirlama WHERE kullanici_id = ?").run(kayit.id);
    return gecersiz;
  }

  const gelenHash = Buffer.from(ozet(kod.trim()), "hex");
  const kayitliHash = Buffer.from(kayit.kodHash, "hex");
  if (gelenHash.length !== kayitliHash.length || !crypto.timingSafeEqual(gelenHash, kayitliHash)) {
    if (kayit.deneme + 1 >= MAX_SIFIRLAMA_DENEME) {
      db.prepare("DELETE FROM sifre_sifirlama WHERE kullanici_id = ?").run(kayit.id);
    } else {
      db.prepare("UPDATE sifre_sifirlama SET deneme = deneme + 1 WHERE kullanici_id = ?").run(kayit.id);
    }
    return gecersiz;
  }

  const yeniHash = bcrypt.hashSync(yeniSifre, 10);
  db.transaction(() => {
    db.prepare("UPDATE kullanicilar SET sifre_hash = ? WHERE id = ?").run(yeniHash, kayit.id);
    db.prepare("DELETE FROM sifre_sifirlama WHERE kullanici_id = ?").run(kayit.id);
    db.prepare("DELETE FROM oturumlar WHERE kullanici_id = ?").run(kayit.id);
  })();

  return { id: kayit.id, email: kayit.email };
}

function ayarGetir(id) {
  const a = db
    .prepare(`
      SELECT uyari_gunu AS uyariGunu,
             site_bildirim AS siteBildirim,
             email_bildirim AS emailBildirim,
             tarayici_bildirim AS tarayiciBildirim
      FROM kullanicilar WHERE id = ?
    `)
    .get(id);
  if (!a) return { uyariGunu: 3, siteBildirim: true, emailBildirim: false, tarayiciBildirim: false };
  return {
    uyariGunu: a.uyariGunu,
    siteBildirim: a.siteBildirim === 1,
    emailBildirim: a.emailBildirim === 1,
    tarayiciBildirim: a.tarayiciBildirim === 1,
  };
}

function ayarKaydet(id, { uyariGunu, siteBildirim, emailBildirim, tarayiciBildirim } = {}) {
  if (!Number.isInteger(uyariGunu) || uyariGunu < 0 || uyariGunu > 30) {
    return { hata: "Uyarı günü 0 ile 30 arasında bir tam sayı olmalı." };
  }
  const kanallar = [
    [siteBildirim, "Site bildirimi"],
    [emailBildirim, "E-posta bildirimi"],
    [tarayiciBildirim, "Tarayıcı bildirimi"],
  ];
  for (const [deger, ad] of kanallar) {
    if (typeof deger !== "boolean") {
      return { hata: `${ad} açık ya da kapalı olmalı.` };
    }
  }

  db.prepare(
    "UPDATE kullanicilar SET uyari_gunu = ?, site_bildirim = ?, email_bildirim = ?, tarayici_bildirim = ? WHERE id = ?"
  ).run(uyariGunu, siteBildirim ? 1 : 0, emailBildirim ? 1 : 0, tarayiciBildirim ? 1 : 0, id);

  return { uyariGunu, siteBildirim, emailBildirim, tarayiciBildirim };
}

function kullaniciProfilGetir(id) {
  const k = db.prepare("SELECT id, email, sifre_hash, google_id, olusturma FROM kullanicilar WHERE id = ?").get(id);
  if (!k) return null;
  return {
    email: k.email,
    sifreVar: Boolean(k.sifre_hash),
    googleBagli: Boolean(k.google_id),
    olusturma: k.olusturma,
  };
}

function sifreDegistir(kullaniciId, mevcutToken, { mevcutSifre, yeniSifre } = {}) {
  const sHata = sifreHatasi(yeniSifre);
  if (sHata) return { hata: sHata };

  const k = db.prepare("SELECT id, sifre_hash FROM kullanicilar WHERE id = ?").get(kullaniciId);
  if (!k) return { hata: "Kullanıcı bulunamadı." };

  if (k.sifre_hash) {
    if (typeof mevcutSifre !== "string" || !bcrypt.compareSync(mevcutSifre, k.sifre_hash)) {
      return { hata: "Mevcut şifre hatalı." };
    }
  }

  const yeniHash = bcrypt.hashSync(yeniSifre, 10);
  db.transaction(() => {
    db.prepare("UPDATE kullanicilar SET sifre_hash = ? WHERE id = ?").run(yeniHash, kullaniciId);
    if (typeof mevcutToken === "string" && mevcutToken) {
      db.prepare("DELETE FROM oturumlar WHERE kullanici_id = ? AND token != ?").run(kullaniciId, ozet(mevcutToken));
    } else {
      db.prepare("DELETE FROM oturumlar WHERE kullanici_id = ?").run(kullaniciId);
    }
  })();

  return { tamam: true };
}

function tumOturumlariSil(kullaniciId) {
  db.prepare("DELETE FROM oturumlar WHERE kullanici_id = ?").run(kullaniciId);
}

function hesapSil(kullaniciId, { sifre, onayEmail } = {}) {
  const k = db.prepare("SELECT id, email, sifre_hash FROM kullanicilar WHERE id = ?").get(kullaniciId);
  if (!k) return { hata: "Kullanıcı bulunamadı." };

  if (k.sifre_hash) {
    if (typeof sifre !== "string" || !bcrypt.compareSync(sifre, k.sifre_hash)) {
      return { hata: "Hesabı silmek için mevcut şifrenizi doğru girin." };
    }
  } else if (typeof onayEmail !== "string" || onayEmail.trim().toLowerCase() !== k.email) {
    return { hata: "Onay için e-posta adresinizi eksiksiz yazın." };
  }

  // abonelikler tablosunda ON DELETE CASCADE olmadığı için önce abonelikleri temizliyoruz
  db.transaction(() => {
    db.prepare("DELETE FROM abonelikler WHERE kullanici_id = ?").run(kullaniciId);
    db.prepare("DELETE FROM kullanicilar WHERE id = ?").run(kullaniciId);
  })();

  return { tamam: true };
}

module.exports = {
  OTURUM_SURESI_MS, kayitOl, girisYap, googleIleGiris, oturumOlustur, oturumdanKullanici, oturumSil,
  sifreSifirlamaKoduOlustur, sifreSifirla,
  ayarGetir, ayarKaydet,
  kullaniciProfilGetir, sifreDegistir, tumOturumlariSil, hesapSil,
};