const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");

const dbYolu = process.env.DB_YOLU
  ? path.resolve(process.env.DB_YOLU)
  : path.join(__dirname, "abonelik.db");
fs.mkdirSync(path.dirname(dbYolu), { recursive: true });

const db = new Database(dbYolu);
db.dosyaYolu = dbYolu;

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS kullanicilar (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    email       TEXT NOT NULL UNIQUE,
    sifre_hash  TEXT,
    olusturma   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS abonelikler (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    isim             TEXT    NOT NULL,
    tutar            REAL    NOT NULL CHECK (tutar > 0),
    periyot          TEXT    NOT NULL CHECK (periyot IN ('gunluk', 'haftalik', 'aylik', 'yillik')),
    periyot_araligi  INTEGER NOT NULL DEFAULT 1 CHECK (periyot_araligi >= 1),
    periyot_yonu     TEXT    NOT NULL DEFAULT 'aralik' CHECK (periyot_yonu IN ('aralik', 'siklik')),
    sonraki_odeme    TEXT    NOT NULL,
    odeme_gunu       INTEGER
  );

  CREATE TABLE IF NOT EXISTS oturumlar (
    token         TEXT PRIMARY KEY,
    kullanici_id  INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
    bitis         INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sifre_sifirlama (
    kullanici_id  INTEGER PRIMARY KEY REFERENCES kullanicilar(id) ON DELETE CASCADE,
    kod_hash      TEXT    NOT NULL,
    bitis         INTEGER NOT NULL,
    deneme        INTEGER NOT NULL DEFAULT 0
  );
`);

// Eski tabloya kullanici_id sütunu ekle (sadece bir kez çalışır)
const sutunlar = db.prepare("PRAGMA table_info(abonelikler)").all().map((s) => s.name);
if (!sutunlar.includes("kullanici_id")) {
  db.exec("ALTER TABLE abonelikler ADD COLUMN kullanici_id INTEGER REFERENCES kullanicilar(id)");
}

// Esnek periyot aralığı ve günlük birim için abonelikler tablosunu güncelle (sadece bir kez çalışır)
if (!sutunlar.includes("periyot_araligi")) {
  db.pragma("foreign_keys = OFF");
  db.transaction(() => {
    db.exec(`
      CREATE TABLE abonelikler_yeni (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        isim             TEXT    NOT NULL,
        tutar            REAL    NOT NULL CHECK (tutar > 0),
        periyot          TEXT    NOT NULL CHECK (periyot IN ('gunluk', 'haftalik', 'aylik', 'yillik')),
        periyot_araligi  INTEGER NOT NULL DEFAULT 1 CHECK (periyot_araligi >= 1),
        periyot_yonu     TEXT    NOT NULL DEFAULT 'aralik' CHECK (periyot_yonu IN ('aralik', 'siklik')),
        sonraki_odeme    TEXT    NOT NULL,
        odeme_gunu       INTEGER,
        kullanici_id     INTEGER REFERENCES kullanicilar(id)
      );
      INSERT INTO abonelikler_yeni (id, isim, tutar, periyot, periyot_araligi, periyot_yonu, sonraki_odeme, odeme_gunu, kullanici_id)
        SELECT id, isim, tutar, periyot, 1, 'aralik', sonraki_odeme, odeme_gunu, kullanici_id FROM abonelikler;
      DROP TABLE abonelikler;
      ALTER TABLE abonelikler_yeni RENAME TO abonelikler;
    `);
  })();
  db.pragma("foreign_keys = ON");
}

// Sıklık yönü (aralık / birim içi tekrar) sütunu ekle (sadece bir kez çalışır)
const guncelAbonelikSutunlari = db.prepare("PRAGMA table_info(abonelikler)").all().map((s) => s.name);
if (!guncelAbonelikSutunlari.includes("periyot_yonu")) {
  db.exec("ALTER TABLE abonelikler ADD COLUMN periyot_yonu TEXT NOT NULL DEFAULT 'aralik' CHECK (periyot_yonu IN ('aralik', 'siklik'))");
}

// Ödemeler (taksit / tek seferlik) için sütunlar (sadece bir kez çalışır)
const odemeSutunlari = {
  tur: "TEXT NOT NULL DEFAULT 'abonelik' CHECK (tur IN ('abonelik', 'odeme'))",
  taksit_sayisi: "INTEGER",
  odenen_taksit: "INTEGER NOT NULL DEFAULT 0",
  toplam_tutar: "REAL",
  durduruldu: "INTEGER NOT NULL DEFAULT 0",
};
const mevcutAbonelikSutunlari = db.prepare("PRAGMA table_info(abonelikler)").all().map((s) => s.name);
for (const [ad, tanim] of Object.entries(odemeSutunlari)) {
  if (!mevcutAbonelikSutunlari.includes(ad)) {
    db.exec(`ALTER TABLE abonelikler ADD COLUMN ${ad} ${tanim}`);
  }
}

// Bildirim ayarları ve Google girişi için kullanıcı tablosuna sütunlar (sadece bir kez çalışır)
const kullaniciSutunlari = db.prepare("PRAGMA table_info(kullanicilar)").all().map((s) => s.name);
const eklenecekSutunlar = {
  uyari_gunu: "INTEGER NOT NULL DEFAULT 3",
  email_bildirim: "INTEGER NOT NULL DEFAULT 0",
  telegram_chat_id: "TEXT",
  site_bildirim: "INTEGER NOT NULL DEFAULT 1",
  tarayici_bildirim: "INTEGER NOT NULL DEFAULT 0",
  google_id: "TEXT",
};
for (const [ad, tanim] of Object.entries(eklenecekSutunlar)) {
  if (!kullaniciSutunlari.includes(ad)) {
    db.exec(`ALTER TABLE kullanicilar ADD COLUMN ${ad} ${tanim}`);
  }
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_kullanicilar_google_id ON kullanicilar(google_id) WHERE google_id IS NOT NULL");

// Google ile kayıt olacak kullanıcılar için sifre_hash sütununu boş bırakılabilir yap (sadece bir kez çalışır)
const sifreSutunu = db.prepare("PRAGMA table_info(kullanicilar)").all().find((s) => s.name === "sifre_hash");
if (sifreSutunu && sifreSutunu.notnull === 1) {
  db.pragma("foreign_keys = OFF");
  db.transaction(() => {
    db.exec(`
      CREATE TABLE kullanicilar_yeni (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        email             TEXT NOT NULL UNIQUE,
        sifre_hash        TEXT,
        olusturma         TEXT NOT NULL DEFAULT (datetime('now')),
        uyari_gunu        INTEGER NOT NULL DEFAULT 3,
        email_bildirim    INTEGER NOT NULL DEFAULT 0,
        telegram_chat_id  TEXT,
        site_bildirim     INTEGER NOT NULL DEFAULT 1,
        tarayici_bildirim INTEGER NOT NULL DEFAULT 0,
        google_id         TEXT
      );
      INSERT INTO kullanicilar_yeni (
        id, email, sifre_hash, olusturma, uyari_gunu, email_bildirim, telegram_chat_id, site_bildirim, tarayici_bildirim, google_id
      )
      SELECT id, email, sifre_hash, olusturma, uyari_gunu, email_bildirim, telegram_chat_id, site_bildirim, tarayici_bildirim, google_id
      FROM kullanicilar;
      DROP TABLE kullanicilar;
      ALTER TABLE kullanicilar_yeni RENAME TO kullanicilar;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_kullanicilar_google_id ON kullanicilar(google_id) WHERE google_id IS NOT NULL;
    `);
  })();
  db.pragma("foreign_keys = ON");
}

// Hangi ödemeye hangi kanaldan bildirim gitti
db.exec(`
  CREATE TABLE IF NOT EXISTS bildirimler (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    abonelik_id    INTEGER NOT NULL REFERENCES abonelikler(id) ON DELETE CASCADE,
    sonraki_odeme  TEXT    NOT NULL,
    tur            TEXT    NOT NULL,
    kanal          TEXT    NOT NULL,
    gonderim       TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (abonelik_id, sonraki_odeme, tur, kanal)
  );
`);

// Site içi bildirimlerin gelen kutusu
db.exec(`
  CREATE TABLE IF NOT EXISTS site_bildirimleri (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kullanici_id  INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
    mesaj         TEXT    NOT NULL,
    okundu        INTEGER NOT NULL DEFAULT 0,
    olusturma     TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// Ödeme geçmişi (abonelik silinse/güncellense de geçmiş tutar ve ad korunur)
db.exec(`
  CREATE TABLE IF NOT EXISTS odeme_gecmisi (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    kullanici_id  INTEGER NOT NULL REFERENCES kullanicilar(id) ON DELETE CASCADE,
    abonelik_id   INTEGER REFERENCES abonelikler(id) ON DELETE SET NULL,
    abonelik_adi  TEXT    NOT NULL,
    tutar         REAL    NOT NULL CHECK (tutar > 0),
    odeme_tarihi  TEXT    NOT NULL,
    olusturma     TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// Ödeme geçmişinde kaçıncı taksit olduğunu tutmak için (sadece bir kez çalışır)
const gecmisSutunlari = db.prepare("PRAGMA table_info(odeme_gecmisi)").all().map((s) => s.name);
for (const ad of ["taksit_no", "taksit_sayisi"]) {
  if (!gecmisSutunlari.includes(ad)) {
    db.exec(`ALTER TABLE odeme_gecmisi ADD COLUMN ${ad} INTEGER`);
  }
}

module.exports = db;