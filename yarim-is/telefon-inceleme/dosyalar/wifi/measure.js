// Review helper: lengths of the strip texts and a rough line estimate.
const texts = {
  'home, first 2 min': 'Sunucuya bağlanamıyorum. Önce Wi-Fi’ye bak, sunucuyla aynı ağda olman lazım. Girdiklerin duruyor, bağlanınca gider.',
  'home, moved': 'Önce Wi-Fi’ye bak, sunucuyla aynı ağda mısın? Aynı ağdaysan adres değişmiş olabilir, kankandan yeni bağlantıyı iste →',
  'other, not answered, editable': 'Sunucuya bağlanamıyorum, internetin var mı? Girdiklerin kaydedildi, bağlanınca gönderilir. Adresi düzelt →',
  'other, not answered, moved': 'Önce internetine bak. İnternetin varsa adres değişmiş olabilir, kankandan yeni bağlantıyı iste →',
  'OLD longest (editable)': 'Sunucuya bağlanamıyorum. Girdiklerin kaydedildi, bağlanınca gönderilir. Adresi düzelt →',
  'OLD moved': 'Adres değişmiş olabilir. Kankandan yeni bağlantıyı iste →',
};
// average advance of a sans-serif UI face at semibold, in em (rough: 0.50 to 0.56)
for (const em of [0.5, 0.56]) {
  console.log(`\naverage glyph advance ${em} em`);
  for (const [name, text] of Object.entries(texts)) {
    const row = [];
    for (const width of [320, 360, 393, 412]) {
      for (const scale of [1, 1.3, 2]) {
        const perLine = Math.floor((width - 16 * 2 - 6 - 8) / (11 * scale * em));
        // greedy word wrap
        let lines = 1, used = 0;
        for (const word of text.split(' ')) {
          const need = (used ? 1 : 0) + [...word].length;
          if (used + need > perLine) { lines += 1; used = [...word].length; } else used += need;
        }
        row.push(`${width}dp x${scale}: ${lines}`);
      }
    }
    console.log(`${[...text].length} chars  ${name}\n    ${row.join(' | ')}`);
  }
}
