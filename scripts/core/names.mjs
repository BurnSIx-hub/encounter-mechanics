/** Имена существ: русское и английское из одной строки */

export function splitName(name) {
  const s = String(name ?? "").trim();
  let m = s.match(/^(.+?)\s*\[([^\]]+)\]\s*$/);
  if (m) return { name: m[1].trim(), en: m[2].trim() };
  m = s.match(/^(.+?)\s+\/\s+([A-Za-z].*)$/);
  if (m) return { name: m[1].trim(), en: m[2].trim() };
  if (/[A-Za-z]/.test(s) && !/[А-Яа-яЁё]/.test(s)) return { name: s, en: s };
  return { name: s, en: "" };
}

/** Доброе ли мировоззрение: текст свободный, русский или английский, с опечатками */
export function isGood(alignment) {
  const s = String(alignment ?? "").toLowerCase();
  if (!s || /не\s*-?\s*добр|недобр|кроме добр|non-?\s*good|not good/.test(s)) return false;
  // «добрый (50 %) или злой (50 %)» и «любое» — не приговор
  if (/зл(ой|ая|ое|ые)|evil/.test(s)) return false;
  return /добр|\bgood\b/.test(s) || /(^|[\s-])[пхн]д($|[\s-])/.test(s);
}

/** «Бром Мартиков», «Шипболдт «Шип» Дёрст» — имя с фамилией: такое существо одно */
export const isProper = (name) => /[А-ЯЁа-яё]/.test(name) && /\s«?[А-ЯЁ][а-яё’'-]+/.test(String(name));

export const normName = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/[’ʼ`´‘]/g, "'")
  .replace(/[^\p{L}\p{N}']+/gu, " ").trim();

/** «Dragon, Adult Red» и «Adult Red Dragon» — одно существо */
export function dedupeKey(name) {
  const { name: ru, en } = splitName(name);
  const n = normName(en || ru);
  return (en ? "en:" : "ru:") + (en ? n.split(" ").sort().join(" ") : n);
}
