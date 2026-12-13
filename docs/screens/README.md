# Ekran görüntüleri

Buradaki PNG'ler elle çekilmez; `node e2e/smoke.mjs` uçtan uca testi çalışırken üretir.
Test gerçek sunucuyu geçici bir veritabanıyla başlatır, iki kullanıcı kaydeder, aralarında
bir adım çelıncı oynatır, sonucu kesinleştirir ve kazananın "KOYDUM MU?" bildirimini gönderir;
ana sayfalarda süren bir şey de görünsün diye ikinci bir çelıncı (Su İçme Yarışı) açık bırakır.
Ardından web derlemesini Chromium'da açıp her ekranı yakalar. Sonra davet bağlantısını dener
(önce sunucunun açtığı davet sayfası, sonra üçüncü bir hesapla, Can'la, uygulamadaki davet
ekranı) ve en son saati haftalık özet zamanına alıp gelen kutusuna düşen özet kartını çeker.

Yani bu görüntüler sahte veriyle değil, uygulamanın kendi ürettiği veriyle çekilmiştir.

| Dosya | Ne gösteriyor |
|---|---|
| `01-login.png` | Giriş ekranı |
| `02-home-loser.png` | Kaybedenin ana sayfası |
| `03-shame.png` | Rezillik ekranı: gelen KOYDUM |
| `04-winner.png` | Kazananın sonuç ekranı: laf çoktan gittiği için kaybedenin satırında "KOYDUN 🍆" yazıyor, üstte yeni rozet bildirimi var |
| `05-home-winner.png` | Kazananın ana sayfası ve biten çelıncın altındaki "KOYDUM MU?" düğmesi |
| `06-inbox.png` | Kazananın gelen kutusu |
| `07-invite-page.png` | Paylaşılan davet bağlantısının açtığı, sunucunun kendi sunduğu davet sayfası: kurulum adımları, kopyalanacak adres ve "Kurulmuyor mu?" |
| `08-invite-app.png` | Uygulamadaki davet ekranı: tek dokunuşla "Artık kankasınız" |
| `09-weekly-recap.png` | Gelen kutusunda haftalık özet kartı |
