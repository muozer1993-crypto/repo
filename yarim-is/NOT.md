# Yarım iş notu (29 Aralık 2026)

Yeni görünüş (ana ekran, çelınc sayfası, sonuç ekranı) yarıda kaldı: üç ekranı yazan yedi alt görev haftalık kullanım sınırına takılıp kesildi. Hiçbir şey silinmedi, ana dala birleştirilmedi, yayın yapılmadı.

Nerede ne var:
- `claude/yeni-gorunus` (984d3ee): temel. Baş harfli daireler, sekme çubuğunda "+", "bugünün işi" hesabı, çelınc sayfasının parçalara bölünmesi ve parçaların sözleşmeleri. Bütün kontroller bu kayıtta yeşildi.
- Bu dal: 984d3ee üstünde iki yarım kayıt. 05d1744 sunucu (rövanş kuralı, gün tablosunun verisi), b5568a6 telefon ("yarın dürt beni"). İkisi de yarıda kesildi; derlenmedi, test edilmedi, testi ve belgesi yok.
- Ana ekran, çelınc sayfası, bugün kartı, kişiler tablosu ve sonuç ekranı için hiç kod yazılmadı; bu beş parça baştan yazılacak.

Bu klasörde:
- `briefs/`: yedi parçanın iş tanımı (kim hangi dosyaya dokunur, sözleşmeler, kararlar). Önce `common.txt`.
- `maps/`: eski üç ekranın, tasarım sisteminin, verinin ve sunucu kurallarının haritaları. Satır numaraları 214849f'ye göre.
- `patches/`: iki yarım parçanın yaması (984d3ee'ye göre; bu daldaki iki kayıtla aynı içerik).
- `tools/`: birleştirme ve kontrol betikleri, ekran resmi düzeneği (`shots/`), alt görevleri başlatan iş akışı betiği. İçlerindeki yollar o oturumun geçici klasörünü gösterir; yeni oturumda düzeltilmeli.
- `telefon-inceleme/`: `claude/telefonda-gorulenler` dalındaki dört düzeltmenin bağımsız incelemesi (`inceleme.txt`) ve inceleyenlerin deneme dosyaları. Dördü de bildirilen sorunu çözüyor; doğrulanan pürüzlerin hiçbiri düzeltilmedi.

Devam ederken: `claude/yeni-dil` dalına 95d74a5 geldi, `claude/yeni-gorunus` hâlâ 214849f üstünde; birleştirirken alınacak. Sıra: beş parçayı yaz, iki yarım parçayı bitir, home, page, today, people, results, server, poke sırasıyla birleştir, kontrolleri çalıştır, bağımsız inceleme, ekran resimleri.
