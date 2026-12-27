# KOYDUM — telefon uygulaması

Expo SDK 57 + expo-router ile yazılmış KOYDUM uygulaması. Kurulum, telefonda açma, APK ve EAS
derlemeleri kökteki [README.md](../../README.md)'de anlatılıyor; sözleşme [SPEC.md](../../SPEC.md)
bölüm 3.

* Bağımlılıklar kökte kurulur: burada ayrıca `npm install` çalıştırma.
* Uygulamayı kökten başlat: `npm run mobile` (Metro önbelleğini temizleyerek: `npm run mobile:clear`).
* Rotalar `src/app/` altında (`app/` değil); `@/*` kısaltması `src/*`'ı gösterir.
* Kontroller (bu klasörde): `npx tsc --noEmit`, `npx jest`, `npx expo lint`,
  `npx expo export --platform web`. Bunlardan kökteki `npm test` yalnızca jest testlerini,
  `npm run typecheck` tsc kontrolünü, `npm run lint` de `expo lint`'i çalıştırır; web derlemesini
  (`npx expo export --platform web`) kökte çalıştıran bir komut yok, onu burada ayrıca dene.
  `app.json` değiştiyse web derlemesini `--clear` ile al (`npm run export:web` öyle alır): Metro'nun
  önbelleği eski ayarı paketin içinde tutar.
