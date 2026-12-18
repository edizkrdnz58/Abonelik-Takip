const db = require("./veritabani");

const GECERLI_PERIYOTLAR = ["gunluk", "haftalik", "aylik", "yillik"];
const GECERLI_PERIYOT_YONLERI = ["aralik", "siklik"];
const GECERLI_TURLER = ["abonelik", "odeme"];

function yuvarla2(sayi) {
  return Math.round(sayi * 100) / 100;
}

// --- Veri (SQLite) ---

const SUTUNLAR = `id, tur, isim, tutar, periyot, periyot_araligi AS periyotAraligi, periyot_yonu AS periyotYonu,
  sonraki_odeme AS sonrakiOdeme, odeme_gunu AS odemeGunu,
  taksit_sayisi AS taksitSayisi, odenen_taksit AS odenenTaksit, toplam_tutar AS toplamTutar,
  durduruldu`;

function tamamlandiMi(a) {
  return a.tur === "odeme" && a.taksitSayisi > 0 && a.odenenTaksit >= a.taksitSayisi;
}

// Her sorguda kullanici_id kontrolü var: kimse başkasının kaydına erişemez.

function listele(kullaniciId) {
  return db.prepare(`SELECT ${SUTUNLAR} FROM abonelikler WHERE kullanici_id = ?`).all(kullaniciId);
}

function getir(id, kullaniciId) {
  return db.prepare(`SELECT ${SUTUNLAR} FROM abonelikler WHERE id = ? AND kullanici_id = ?`).get(id, kullaniciId);
}

// İstekten gelen gövdeyi doğrular ve kayda hazır hale getirir: { veri } veya { hata }
function govdeHazirla(govde = {}) {
  const tur = govde.tur ?? "abonelik";
  if (!GECERLI_TURLER.includes(tur)) return { hata: "Kayıt türü geçerli değil." };

  const v = {
    tur,
    isim: govde.isim,
    tutar: govde.tutar,
    periyot: govde.periyot,
    periyotAraligi: govde.periyotAraligi ?? 1,
    periyotYonu: govde.periyotYonu ?? "aralik",
    sonrakiOdeme: govde.sonrakiOdeme,
    taksitSayisi: null,
    odenenTaksit: 0,
    toplamTutar: null,
  };

  if (tur === "odeme") {
    const { toplamTutar, taksitSayisi } = govde;
    const odenenTaksit = govde.odenenTaksit ?? 0;
    if (typeof toplamTutar !== "number" || !Number.isFinite(toplamTutar) || toplamTutar <= 0) {
      return { hata: "Toplam tutar 0'dan büyük bir sayı olmalı." };
    }
    if (!Number.isInteger(taksitSayisi) || taksitSayisi < 1 || taksitSayisi > 360) {
      return { hata: "Taksit sayısı 1 ile 360 arasında bir tam sayı olmalı." };
    }
    if (!Number.isInteger(odenenTaksit) || odenenTaksit < 0 || odenenTaksit > taksitSayisi) {
      return { hata: "Ödenen taksit sayısı, toplam taksit sayısını geçemez." };
    }
    v.toplamTutar = yuvarla2(toplamTutar);
    v.taksitSayisi = taksitSayisi;
    v.odenenTaksit = odenenTaksit;
    v.tutar = yuvarla2(toplamTutar / taksitSayisi);
    if (taksitSayisi === 1) {
      v.periyot = "aylik";
      v.periyotAraligi = 1;
      v.periyotYonu = "aralik";
    }
  }

  const hata = dogrula(v);
  if (hata) return { hata };

  v.isim = v.isim.trim();
  if (v.periyotAraligi === 1) v.periyotYonu = "aralik";
  return { veri: v };
}

function ekle(kullaniciId, v) {
  const gun = Number(v.sonrakiOdeme.split("-")[2]);
  const sonuc = db
    .prepare(`
      INSERT INTO abonelikler
        (kullanici_id, tur, isim, tutar, periyot, periyot_araligi, periyot_yonu, sonraki_odeme, odeme_gunu,
         taksit_sayisi, odenen_taksit, toplam_tutar)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      kullaniciId, v.tur, v.isim, v.tutar, v.periyot, v.periyotAraligi, v.periyotYonu, v.sonrakiOdeme, gun,
      v.taksitSayisi, v.odenenTaksit, v.toplamTutar
    );
  return getir(sonuc.lastInsertRowid, kullaniciId);
}

function guncelle(id, kullaniciId, v, odemeGunu) {
  db.prepare(`
    UPDATE abonelikler
    SET tur = ?, isim = ?, tutar = ?, periyot = ?, periyot_araligi = ?, periyot_yonu = ?, sonraki_odeme = ?,
        odeme_gunu = ?, taksit_sayisi = ?, odenen_taksit = ?, toplam_tutar = ?
    WHERE id = ? AND kullanici_id = ?
  `).run(
    v.tur, v.isim, v.tutar, v.periyot, v.periyotAraligi, v.periyotYonu, v.sonrakiOdeme,
    odemeGunu, v.taksitSayisi, v.odenenTaksit, v.toplamTutar, id, kullaniciId
  );
  return getir(id, kullaniciId);
}

function tarihGuncelle(id, kullaniciId, sonrakiOdeme) {
  db.prepare("UPDATE abonelikler SET sonraki_odeme = ? WHERE id = ? AND kullanici_id = ?")
    .run(sonrakiOdeme, id, kullaniciId);
  return getir(id, kullaniciId);
}

function sil(id, kullaniciId) {
  return db.prepare("DELETE FROM abonelikler WHERE id = ? AND kullanici_id = ?").run(id, kullaniciId).changes > 0;
}

function odendiKaydet(id, kullaniciId) {
  const islem = db.transaction(() => {
    const a = getir(id, kullaniciId);
    if (!a) return null;
    if (a.durduruldu === 1) return { hata: "Dondurulmuş abonelik için ödeme kaydedilemez. Önce devam ettirin." };
    if (tamamlandiMi(a)) return { hata: "Bu ödemenin tüm taksitleri zaten ödendi." };

    let taksitNo = null;
    let yeniTarih = sonrakiTarihHesapla(a);

    if (a.tur === "odeme") {
      taksitNo = a.odenenTaksit + 1;
      // Son taksitte tarih ileri alınmaz; ödeme "tamamlandı" olur
      if (taksitNo >= a.taksitSayisi) yeniTarih = a.sonrakiOdeme;
      db.prepare("UPDATE abonelikler SET sonraki_odeme = ?, odenen_taksit = ? WHERE id = ? AND kullanici_id = ?")
        .run(yeniTarih, taksitNo, id, kullaniciId);
    } else {
      db.prepare("UPDATE abonelikler SET sonraki_odeme = ? WHERE id = ? AND kullanici_id = ?")
        .run(yeniTarih, id, kullaniciId);
    }

    const eklenen = db.prepare(`
      INSERT INTO odeme_gecmisi (kullanici_id, abonelik_id, abonelik_adi, tutar, odeme_tarihi, taksit_no, taksit_sayisi)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(kullaniciId, id, a.isim, a.tutar, a.sonrakiOdeme, taksitNo, a.tur === "odeme" ? a.taksitSayisi : null);

    return { abonelik: getir(id, kullaniciId), gecmisId: Number(eklenen.lastInsertRowid) };
  });

  return islem();
}

// Sadece abonelikler dondurulabilir. Devam ettirilince ücret o gün alınır ve yeni periyot günü o gün olur.
function durdur(id, kullaniciId) {
  const a = getir(id, kullaniciId);
  if (!a) return null;
  if (a.tur !== "abonelik") return { hata: "Yalnızca abonelikler dondurulabilir." };
  if (a.durduruldu === 1) return { hata: "Abonelik zaten dondurulmuş." };
  db.prepare("UPDATE abonelikler SET durduruldu = 1 WHERE id = ? AND kullanici_id = ?").run(id, kullaniciId);
  return { abonelik: getir(id, kullaniciId) };
}

function devamEttir(id, kullaniciId) {
  const a = getir(id, kullaniciId);
  if (!a) return null;
  if (a.durduruldu !== 1) return { hata: "Abonelik dondurulmuş değil." };
  const bugun = new Date();
  const yeniTarih = tarihiMetneCevir(bugun);
  db.prepare("UPDATE abonelikler SET durduruldu = 0, sonraki_odeme = ?, odeme_gunu = ? WHERE id = ? AND kullanici_id = ?")
    .run(yeniTarih, bugun.getDate(), id, kullaniciId);
  return { abonelik: getir(id, kullaniciId) };
}

function odemeGeriAl(id, kullaniciId, { sonrakiOdeme, gecmisId }) {
  const islem = db.transaction(() => {
    const a = getir(id, kullaniciId);
    if (!a) return null;

    db.prepare("UPDATE abonelikler SET sonraki_odeme = ? WHERE id = ? AND kullanici_id = ?")
      .run(sonrakiOdeme, id, kullaniciId);

    if (Number.isInteger(gecmisId) && gecmisId > 0) {
      const gecmis = db
        .prepare("SELECT taksit_no AS taksitNo FROM odeme_gecmisi WHERE id = ? AND kullanici_id = ? AND abonelik_id = ?")
        .get(gecmisId, kullaniciId, id);
      if (gecmis) {
        db.prepare("DELETE FROM odeme_gecmisi WHERE id = ? AND kullanici_id = ?").run(gecmisId, kullaniciId);
        // Taksitli ödemede geri alınan taksiti sayaçtan düş
        if (a.tur === "odeme" && gecmis.taksitNo !== null && a.odenenTaksit > 0) {
          db.prepare("UPDATE abonelikler SET odenen_taksit = odenen_taksit - 1 WHERE id = ? AND kullanici_id = ?")
            .run(id, kullaniciId);
        }
      }
    }

    return getir(id, kullaniciId);
  });

  return islem();
}

function odemeGecmisiGetir(kullaniciId) {
  const kayitlar = db.prepare(`
    SELECT id, abonelik_id AS abonelikId, abonelik_adi AS abonelikAdi,
           tutar, odeme_tarihi AS odemeTarihi, olusturma,
           taksit_no AS taksitNo, taksit_sayisi AS taksitSayisi
    FROM odeme_gecmisi
    WHERE kullanici_id = ?
    ORDER BY id DESC
    LIMIT 50
  `).all(kullaniciId);

  const simdi = new Date();
  const buYil = simdi.getFullYear();
  const buAy = simdi.getMonth();

  // Ayın ilk gününden biraz öncesini çekip yerel saatle tam bu ayı topluyoruz
  const sonKayitlar = db.prepare(`
    SELECT tutar, olusturma
    FROM odeme_gecmisi
    WHERE kullanici_id = ? AND olusturma >= datetime('now', '-32 days')
  `).all(kullaniciId);

  let buAyOdenenToplam = 0;
  let buAyOdenenAdet = 0;
  for (const k of sonKayitlar) {
    const tarih = new Date(k.olusturma.replace(" ", "T") + "Z");
    if (tarih.getFullYear() === buYil && tarih.getMonth() === buAy) {
      buAyOdenenToplam += k.tutar;
      buAyOdenenAdet++;
    }
  }

  return { kayitlar, buAyOdenenToplam, buAyOdenenAdet };
}

// --- Tarih ---

function tarihiMetneCevir(tarih) {
  const yil = tarih.getFullYear();
  const ay = String(tarih.getMonth() + 1).padStart(2, "0");
  const gun = String(tarih.getDate()).padStart(2, "0");
  return `${yil}-${ay}-${gun}`;
}

function tarihGecerliMi(metin) {
  if (typeof metin !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(metin)) return false;

  const [yil, ay, gun] = metin.split("-").map(Number);
  if (yil < 2000) return false;

  const t = new Date(yil, ay - 1, gun);
  return t.getFullYear() === yil && t.getMonth() === ay - 1 && t.getDate() === gun;
}

function kalanGunHesapla(tarihMetni) {
  const [yil, ay, gun] = tarihMetni.split("-").map(Number);
  const odeme = new Date(yil, ay - 1, gun);

  const bugun = new Date();
  bugun.setHours(0, 0, 0, 0);

  return Math.round((odeme - bugun) / (1000 * 60 * 60 * 24));
}

function ayEkleTarih(yil, ay, gun, ayEkle, odemeGunu) {
  const hedefAyBasi = new Date(yil, ay - 1 + ayEkle, 1);
  const hedefYil = hedefAyBasi.getFullYear();
  const hedefAy = hedefAyBasi.getMonth();

  const ayinSonGunu = new Date(hedefYil, hedefAy + 1, 0).getDate();
  const istenenGun = odemeGunu || gun;

  return tarihiMetneCevir(new Date(hedefYil, hedefAy, Math.min(istenenGun, ayinSonGunu)));
}

function sonrakiTarihHesapla(abonelik) {
  const [yil, ay, gun] = abonelik.sonrakiOdeme.split("-").map(Number);
  const periyot = abonelik.periyot || "aylik";
  const aralik = abonelik.periyotAraligi || 1;
  const yon = abonelik.periyotYonu || "aralik";

  if (yon === "siklik" && aralik > 1) {
    if (periyot === "haftalik") {
      return tarihiMetneCevir(new Date(yil, ay - 1, gun + Math.max(1, Math.round(7 / aralik))));
    }
    if (periyot === "aylik") {
      return tarihiMetneCevir(new Date(yil, ay - 1, gun + Math.max(1, Math.round(30 / aralik))));
    }
    if (periyot === "yillik") {
      if (12 % aralik === 0) return ayEkleTarih(yil, ay, gun, 12 / aralik, abonelik.odemeGunu);
      return tarihiMetneCevir(new Date(yil, ay - 1, gun + Math.max(1, Math.round(365 / aralik))));
    }
  }

  if (periyot === "gunluk") {
    return tarihiMetneCevir(new Date(yil, ay - 1, gun + aralik));
  }

  if (periyot === "haftalik") {
    return tarihiMetneCevir(new Date(yil, ay - 1, gun + 7 * aralik));
  }

  const ayEkle = (periyot === "yillik" ? 12 : 1) * aralik;
  return ayEkleTarih(yil, ay, gun, ayEkle, abonelik.odemeGunu);
}

// --- Doğrulama ve hesaplar ---

// Hata varsa mesaj döner, yoksa null
function dogrula({ isim, tutar, periyot, periyotAraligi = 1, periyotYonu = "aralik", sonrakiOdeme }) {
  if (typeof isim !== "string" || !isim.trim()) return "İsim boş olamaz.";
  if (typeof tutar !== "number" || !Number.isFinite(tutar) || tutar <= 0) {
    return "Tutar 0'dan büyük bir sayı olmalı.";
  }
  if (!GECERLI_PERIYOTLAR.includes(periyot)) return "Periyot gunluk, haftalik, aylik veya yillik olmalı.";
  if (!GECERLI_PERIYOT_YONLERI.includes(periyotYonu)) return "Periyot yönü geçerli değil.";
  if (!Number.isInteger(periyotAraligi) || periyotAraligi < 1 || periyotAraligi > 365) {
    return "Periyot aralığı 1 ile 365 arasında bir tam sayı olmalı.";
  }
  if (periyot === "gunluk" && periyotYonu === "siklik" && periyotAraligi > 1) {
    return "Günlük periyot için günde birden fazla tekrar seçilemez.";
  }
  if (!tarihGecerliMi(sonrakiOdeme)) return "Tarih geçerli değil. Örnek: 2026-12-25";
  return null;
}

function aylikKarsiligi(a) {
  const aralik = a.periyotAraligi || 1;
  const yon = a.periyotYonu || "aralik";
  const carpan = yon === "siklik" ? aralik : 1 / aralik;
  if (a.periyot === "gunluk") return a.tutar * (365 / 12) * carpan;
  if (a.periyot === "haftalik") return a.tutar * (52 / 12) * carpan;
  if (a.periyot === "yillik") return (a.tutar / 12) * carpan;
  return a.tutar * carpan;
}

// Taksitli ödemede kalan borç (yuvarlama farkı son taksite yansır)
function kalanBorcHesapla(a) {
  if (a.tur !== "odeme" || tamamlandiMi(a)) return 0;
  const toplam = a.toplamTutar ?? a.tutar * a.taksitSayisi;
  return Math.max(0, yuvarla2(toplam - a.tutar * a.odenenTaksit));
}

// Taksitli ödemede son taksitin tarihi
function sonTaksitTarihi(a) {
  if (a.tur !== "odeme" || tamamlandiMi(a)) return null;
  const kalan = a.taksitSayisi - a.odenenTaksit;
  let gecici = { ...a };
  for (let i = 1; i < kalan; i++) {
    gecici = { ...gecici, sonrakiOdeme: sonrakiTarihHesapla(gecici) };
  }
  return gecici.sonrakiOdeme;
}

// Önümüzdeki 1 yıl (bugün + 12 ay) içinde ödenecek toplam tutar
function yillikOdemeToplami(a) {
  if (a.tur !== "odeme") return aylikKarsiligi(a) * 12;
  if (tamamlandiMi(a)) return 0;

  const kalanAdet = a.taksitSayisi - a.odenenTaksit;
  const sinirTarih = new Date();
  sinirTarih.setHours(0, 0, 0, 0);
  sinirTarih.setFullYear(sinirTarih.getFullYear() + 1);
  const sinirMetin = tarihiMetneCevir(sinirTarih);

  let eslesenAdet = 0;
  let gecici = { ...a };
  for (let i = 0; i < kalanAdet; i++) {
    if (gecici.sonrakiOdeme >= sinirMetin) break;
    eslesenAdet++;
    gecici = { ...gecici, sonrakiOdeme: sonrakiTarihHesapla(gecici) };
  }

  if (eslesenAdet >= kalanAdet) return kalanBorcHesapla(a);
  return yuvarla2(eslesenAdet * a.tutar);
}

function ozetHesapla(liste) {
  const simdi = new Date();
  const buYil = simdi.getFullYear();
  const buAy = simdi.getMonth() + 1;

  let gecikmisToplam = 0, gecikmisAdet = 0;
  let buAyToplam = 0, buAyAdet = 0;
  let aylikMaliyet = 0, yillikMaliyet = 0;
  let aboneAdet = 0, odemeAdet = 0, kalanBorc = 0, durdurulmusAdet = 0;

  for (const a of liste) {
    if (tamamlandiMi(a)) continue; // biten ödemeler özete girmez
    if (a.durduruldu === 1) { durdurulmusAdet++; continue; } // dondurulanlar toplamlara girmez

    if (a.tur === "odeme") {
      odemeAdet++;
      kalanBorc += kalanBorcHesapla(a);
    } else {
      aboneAdet++;
    }

    const [yil, ay] = a.sonrakiOdeme.split("-").map(Number);
    if (kalanGunHesapla(a.sonrakiOdeme) < 0) {
      gecikmisToplam += a.tutar;
      gecikmisAdet++;
    } else if (yil === buYil && ay === buAy) {
      buAyToplam += a.tutar;
      buAyAdet++;
    }

    // Tek seferlik ödemeler aylık ortalamaya girmez
    if (!(a.tur === "odeme" && a.taksitSayisi === 1)) {
      aylikMaliyet += aylikKarsiligi(a);
    }
    yillikMaliyet += yillikOdemeToplami(a);
  }

  return {
    toplamAdet: aboneAdet + odemeAdet,
    aboneAdet, odemeAdet, durdurulmusAdet,
    gecikmisToplam, gecikmisAdet,
    buAyToplam, buAyAdet,
    aylikMaliyet,
    yillikMaliyet: yuvarla2(yillikMaliyet),
    kalanBorc: yuvarla2(kalanBorc),
  };
}

function aylikTakvimOlaylari(abonelikler, yil, ay) {
  const ayMetni = String(ay).padStart(2, "0");
  const ayBasi = `${yil}-${ayMetni}-01`;
  const aySonGun = new Date(yil, ay, 0).getDate();
  const aySonu = `${yil}-${ayMetni}-${String(aySonGun).padStart(2, "0")}`;
  const olaylar = [];

  for (const a of abonelikler) {
    if (tamamlandiMi(a) || a.durduruldu === 1) continue;
    const kalanTaksit =
      a.tur === "odeme" && a.taksitSayisi ? Math.max(0, a.taksitSayisi - a.odenenTaksit) : Infinity;
    if (kalanTaksit <= 0) continue;

    let gecici = { ...a };
    let adim = 0;
    const MAX_ADIM = 400;

    while (adim < kalanTaksit && adim < MAX_ADIM && gecici.sonrakiOdeme <= aySonu) {
      if (gecici.sonrakiOdeme >= ayBasi) {
        olaylar.push({
          tarih: gecici.sonrakiOdeme,
          gun: Number(gecici.sonrakiOdeme.split("-")[2]),
          id: a.id,
          isim: a.isim,
          tur: a.tur || "abonelik",
          tutar: a.tutar,
          taksitBilgi:
            a.tur === "odeme" && a.taksitSayisi > 1 ? `${a.odenenTaksit + adim + 1}/${a.taksitSayisi}` : null,
          gecikmis: adim === 0 && kalanGunHesapla(a.sonrakiOdeme) < 0,
        });
      }
      if (a.tur === "odeme" && a.taksitSayisi === 1) break;
      const sonraki = sonrakiTarihHesapla(gecici);
      if (!sonraki || sonraki <= gecici.sonrakiOdeme) break;
      gecici = { ...gecici, sonrakiOdeme: sonraki };
      adim++;
    }
  }

  olaylar.sort((a, b) => a.tarih.localeCompare(b.tarih) || a.isim.localeCompare(b.isim, "tr"));
  return olaylar;
}

function icsKacis(metin) {
  return String(metin || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function icsTarih(metin) {
  return metin.replace(/-/g, "");
}

function icsSonrakiGun(metin) {
  const [y, a, g] = metin.split("-").map(Number);
  return icsTarih(tarihiMetneCevir(new Date(y, a - 1, g + 1)));
}

function icsRrule(a) {
  if (a.tur === "odeme" && a.taksitSayisi === 1) return null;
  const aralik = a.periyotAraligi || 1;
  const yon = a.periyotYonu || "aralik";
  if (yon === "siklik" && aralik > 1) return null;

  const freqMap = { gunluk: "DAILY", haftalik: "WEEKLY", aylik: "MONTHLY", yillik: "YEARLY" };
  const freq = freqMap[a.periyot];
  if (!freq) return null;

  const parcalar = [`FREQ=${freq}`, `INTERVAL=${aralik}`];
  if (a.tur === "odeme" && a.taksitSayisi > 1) {
    parcalar.push(`COUNT=${Math.max(1, a.taksitSayisi - a.odenenTaksit)}`);
  }
  return parcalar.join(";");
}

function icsOlustur(abonelikler) {
  const simdiDamga = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const satirlar = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Abonelik Takip//TR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Abonelik Takip",
  ];

  for (const a of abonelikler) {
    if (tamamlandiMi(a) || a.durduruldu === 1) continue;
    const tutar = a.tutar.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const turEtiket = a.tur === "odeme" ? "Ödeme" : "Abonelik";
    const taksit =
      a.tur === "odeme" && a.taksitSayisi > 1 ? ` (${a.odenenTaksit + 1}/${a.taksitSayisi}. taksit)` : "";
    const ozet = `${a.isim}${taksit} - ${tutar} TL`;

    satirlar.push(
      "BEGIN:VEVENT",
      `UID:abonelik-${a.id}-${icsTarih(a.sonrakiOdeme)}@aboneliktakip.app`,
      `DTSTAMP:${simdiDamga}`,
      `DTSTART;VALUE=DATE:${icsTarih(a.sonrakiOdeme)}`,
      `DTEND;VALUE=DATE:${icsSonrakiGun(a.sonrakiOdeme)}`,
      `SUMMARY:${icsKacis(ozet)}`,
      `DESCRIPTION:${icsKacis(`${turEtiket}: ${a.isim} (${tutar} TL)`)}`
    );
    const rrule = icsRrule(a);
    if (rrule) satirlar.push(`RRULE:${rrule}`);
    satirlar.push(
      "BEGIN:VALARM",
      "TRIGGER:-P1D",
      "ACTION:DISPLAY",
      `DESCRIPTION:${icsKacis(`Yarın ödeme: ${ozet}`)}`,
      "END:VALARM",
      "END:VEVENT"
    );
  }

  satirlar.push("END:VCALENDAR", "");
  return satirlar.join("\r\n");
}

module.exports = {
  listele, getir, ekle, guncelle, tarihGuncelle, sil, govdeHazirla, durdur, devamEttir,
  odendiKaydet, odemeGeriAl, odemeGecmisiGetir,
  tarihiMetneCevir, tarihGecerliMi, kalanGunHesapla, sonrakiTarihHesapla,
  dogrula, aylikKarsiligi, ozetHesapla,
  tamamlandiMi, kalanBorcHesapla, sonTaksitTarihi, yillikOdemeToplami,
  aylikTakvimOlaylari, icsOlustur,
};