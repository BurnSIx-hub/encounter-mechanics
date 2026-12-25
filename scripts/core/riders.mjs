/**
 * Когда действует довесок к удару: по какому виду существ («против Великана», «по Исчадию или Нежити», «Not construct or undead»)
 * и не только ли при 20 на кубике. В данных dnd5e у урона нет таких полей: условие пишут словами — в имени активности,
 * в её условии и особой цели, в формуле Midi-QOL или только в описании предмета. Тексты — русские и английские.
 */

const KINDS = {
  aberration: "аберраци\\p{L}*|aberrations?",
  beast: "звер(?:ь|я|ю|е|ем|и|ей|ям|ями|ях)|животн\\p{L}*|beasts?",
  celestial: "небожител\\p{L}*|celestials?",
  construct: "конструкт\\p{L}*|конструкци\\p{L}*|constructs?",
  dragon: "дракон(?:а|у|ом|е|ы|ов|ам|ами|ах)?|dragons?",
  elemental: "элементал(?:ь|я|ю|е|ем|и|ей|ям|ями|ях)|elementals?",
  fey: "фе(?:я|и|е|ю|ей|ям|ями|ях)|fey",
  // «Бестия» у AG — Fiend, а Beast — «Животное»
  fiend: "исчади\\p{L}*|бести(?:я|и|ю|ей|й|ям|ями|ях)|fiends?",
  giant: "великан(?:а|у|ом|е|ы|ов|ам|ами|ах)?|giants?",
  humanoid: "гуманоид\\p{L}*|humanoids?",
  monstrosity: "чудовищ(?:е|а|у|ем|ам|ами|ах)?|монстр(?:а|у|ом|е|ы|ов|ам|ами|ах)?|monstrosit(?:y|ies)",
  ooze: "слиз(?:ь|и|ью|ей|ям|ями|ях)|жиж(?:а|и|е|у|ей|ам|ами|ах)?|oozes?",
  plant: "растени(?:е|я|ю|ем|й|ям|ями|ях)|plants?",
  undead: "нежит(?:ь|и|ью|ей)|undead"
};
const IDS = Object.keys(KINDS);
const WORD = new RegExp(`(?<![\\p{L}])(?:${IDS.map((k) => `(${KINDS[k]})`).join("|")})(?![\\p{L}])`, "giu");
/** «Исчадию или Нежити», «a fiend or an undead», «конструкт, элементаль или великан» — один перечень */
const JOIN = /⟧\s*(?:,\s*)?(?:(?:и|или|либо|and|or|\/)(?=[\s⟦])\s*)?(?:(?:по|против|an?|the|against|vs\.?)\s+)?⟦/giu;

const LIST = "⟦([a-z ]+)⟧";
const ART = "(?:(?:an?|the|any)\\s+)?";
const START = "(?<![\\p{L}])";
const NOT = new RegExp(`${START}(?:не|кроме|за исключением|не\\s+явля\\p{L}+|not|non-?|other than|except(?: for)?|isn['’]?t|aren['’]?t)\\s*${ART}${LIST}|${LIST}\\s+(?:автоматически|automatically)`, "giu");
/** Слова, после которых вид — это цель. Голое «Если чудовище переместилось» — о самом существе, а «пояс силы великана» — о вещи */
const AIM = new RegExp([
  `${START}(?:по|против|люб\\p{L}+|кажд\\p{L}+|явля\\p{L}+|нанос\\p{L}+)\\s+${LIST}`,
  `${START}(?:цель|она|он|оно|существо|это)\\s*(?:—|–|-|это)\\s*${LIST}`,
  `${START}(?:against|versus|vs\\.?|hit|hits|hitting|attack|attacks|attacking|damage to|to|is|it['’]s|are|any|each|every)\\s+${ART}${LIST}`
].join("|"), "giu");
/** Имя вида «Погибель великана», «Giants' Bane», «Dragon Slayer» */
const BANE = new RegExp(`${START}(?:погибел\\p{L}*|истребител\\p{L}*|убийц\\p{L}*|bane of|slayer of)\\s+${ART}${LIST}|${LIST}['’]?s?['’]?\\s+(?:bane|slayer)`, "giu");
/** Имя обещает избранную цель, а какую — не сказано: «Damage vs Sworn Enemy» */
const CHOSEN = /(?<![\p{L}])(?:погибел\p{L}*|истребител\p{L}*|slayer|bane|versus|vs\.?)(?![\p{L}])/iu;

const plain = (s) => String(s ?? "").replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, l) => ` ${l ?? ""} `).replace(/&(?:amp;)?Reference\[[^\]]*\](?:\{([^}]*)\})?/gi, (_, l) => ` ${l ?? ""} `)
  .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** Виды в тексте — метками ⟦giant⟧, соседние через «или» и запятую — одной */
function mark(text) {
  let s = text.replace(WORD, (...m) => `⟦${IDS[m.slice(1, IDS.length + 1).findIndex((x) => x !== undefined)]}⟧`);
  for (let was; was !== s;) { was = s; s = s.replace(JOIN, " "); }
  return s;
}

const grab = (re, s) => [...new Set([...s.matchAll(re)].flatMap((m) => m.slice(1).filter(Boolean).flatMap((x) => x.split(" "))))];

/** Размеченный текст → {in: [...]} | {not: [...]} | null; loose — любой названный вид считается целью */
function limitOf(marked, loose = false) {
  const not = grab(NOT, marked);
  const rest = marked.replace(NOT, " ");
  const only = grab(loose ? new RegExp(LIST, "g") : AIM, rest);
  if (only.length) return { in: only };
  return not.length ? { not } : null;
}

/** Условие Midi-QOL: ["undead","fiend"].includes(target.raceOrType); вид не назван — прочесть нельзя */
function fromCode(code) {
  const s = String(code ?? "");
  if (!/raceOrType|details\.type|creatureType/i.test(s)) return null;
  const ids = IDS.filter((k) => new RegExp(`["'\`]${k}["'\`]`, "i").test(s));
  if (!ids.length) return { in: [] };
  return /!\s*[[(@\w]|!==?/.test(s) ? { not: ids } : { in: ids };
}

const DICE = /\d+\s*[dкд]\s*\d+/i;
const norm = (f) => String(f ?? "").toLowerCase().replace(/(\d)\s*[кд]\s*(?=\d)/g, "$1d").replace(/\s+/g, "");
const hasFormula = (text, f) => new RegExp(`(?<!\\d)${f}(?!\\d)`).test(norm(text));

/** «Умирает» в данных записывают огромным числом: 999, d + 1000 */
const isDeath = (f) => !DICE.test(f) && /\d{3,}/.test(f);
const DEATH = /(?<![\p{L}])(?:умр|умира|погиба|die|dies|dead)(?:\p{L}*)(?![\p{L}])/iu;

/** Описание по предложениям; абзац помнит свой заголовок и все предложения */
function sentences(html) {
  const out = [];
  for (const raw of String(html ?? "").split(/<\/?(?:p|li|ul|ol|div|details|table|tr|td|h\d)\b[^>]*>/i)) {
    const head = /^\s*(?:<[^>]+>\s*)*<(?:strong|em|b|summary)\b[^>]*>(.*?)<\/(?:strong|em|b|summary)>/i.exec(raw);
    const text = plain(raw);
    if (!text) continue;
    const list = text.split(/(?<=[.!?;])\s+(?=[\p{Lu}\d«"[(])/u);
    list.forEach((s, i) => out.push({ text: s, head: head ? plain(head[1]) : "", before: list.slice(0, i) }));
  }
  return out;
}

const bare = (s) => plain(s).toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Что говорит описание об этом уроне: предложение с его формулой, абзац под его именем, а у 999 — предложение, где цель умирает.
 * read(текст, предложения до него в том же абзаце) — прочитанное условие или null
 */
function fromDescription({ name, formulas, description }, read) {
  const list = sentences(description);
  let seen = false;
  const found = [];
  for (const f of formulas.map(norm).filter((x) => DICE.test(x))) {
    for (const { text, before } of list) {
      if (!hasFormula(text, f)) continue;
      seen = true;
      // «1d8 или, если цель — Великан, 2d8»: условие относится к своей половине
      const parts = mark(text).split(/(?<![\p{L}])(?:или|либо|or)(?![\p{L}])/iu);
      const own = parts.filter((p) => hasFormula(p, f)), common = parts.filter((p) => !DICE.test(p));
      const limit = read(own.join(" ¦ "), before) ?? read(common.join(" ¦ "), []);
      // Тот же урон где-то назван без вида — это обычный довесок
      if (!limit) return { seen, limit: null };
      found.push(limit);
    }
  }
  if (!found.length && name) {
    const title = bare(name);
    for (const { text, head } of list) {
      if (!head || bare(head) !== title) continue;
      const limit = read(mark(text.replace(head, " ")), []);
      if (limit) found.push(limit);
    }
  }
  if (!found.length && formulas.map(norm).some(isDeath)) {
    for (const { text } of list) {
      const limit = DEATH.test(text) ? read(mark(text), []) : null;
      if (limit) found.push(limit);
    }
  }
  return { seen, limit: found[0] ?? null };
}

/**
 * По кому действует довесок.
 * @param {{name?: string, condition?: string, special?: string, flavor?: string, code?: string[], formulas?: string[], description?: string}} src
 * @returns {{in: string[]}|{not: string[]}|null} null — по любому; {in: []} — условие есть, но прочесть его не удалось
 */
export function creatureLimit({ name = "", condition = "", special = "", flavor = "", code = [], formulas = [], description = "" }) {
  const title = mark(plain(name));
  // Поля самой активности: точнее них никто не скажет
  const own = limitOf(mark(plain(special)), true) ?? limitOf(mark(plain(condition))) ?? code.map(fromCode).find(Boolean);
  if (own) return own;
  const bane = grab(BANE, title);
  const named = limitOf(title) ?? (bane.length ? { in: bane } : null);
  if (named) return named;
  const told = fromDescription({ name, formulas, description }, (s) => limitOf(s));
  if (told.limit) return told.limit;
  // «Giant», «Fiend or undead», «Construct Damage»: имя — один вид; «Дыхание дракона» сюда не подходит
  if (!told.seen && /^\s*⟦[a-z ]+⟧\s*(?:damage|only|урон)?\s*$/iu.test(title)) return { in: grab(new RegExp(LIST, "g"), title) };
  const said = limitOf(mark(plain(flavor)));
  if (said) return said;
  return CHOSEN.test(plain(name)) ? { in: [] } : null;
}

/** «выпало 20», «roll a 20 on the attack roll», «при критическом ударе»; «19 или 20» и «20 футов» — не сюда */
const TWENTY = new RegExp([
  `${START}(?:выпа\\p{L}+|выбр[ао]\\p{L}+|результат\\p{L}*|натуральн\\p{L}+)\\s+[«"“]?20(?!\\d|\\s*(?:фут|фт))`,
  `${START}при\\s+крит\\p{L}*`,
  `${START}(?:rolls?|rolled|rolling|natural|nat\\.?|on|hit of)\\s+(?:an?\\s+)?(?:natural\\s+)?["“]?20(?!\\d|[\\s-]*(?:feet|foot|ft))`,
  `${START}(?:on|with|scores?|scored)\\s+(?:an?\\s+)?crit(?:ical)?(?![\\p{L}])`
].join("|"), "iu");
/** В имени самой активности хватит и слова: «Урон: крит», «Critical Damage» */
const CRIT_NAME = /(?<![\p{L}])(?:крит(?:\.|а|е|ическ\p{L}*)?|crit(?:ical)?)(?![\p{L}])/iu;
/** У предложения свой повод — обычное попадание: двадцатка из соседнего к нему не относится */
const ON_HIT = /(?:when|whenever|if|each time) you hit|on a hit|(?:когда|если|при|кажд\p{L}+)\s[^,.]*попада/iu;

/** Довесок только при 20 на кубике атаки. Поля те же, что у creatureLimit */
export function onlyOnTwenty({ name = "", condition = "", special = "", flavor = "", formulas = [], description = "" }) {
  if ([name, condition, special, flavor].some((s) => TWENTY.test(plain(s))) || CRIT_NAME.test(plain(name))) return true;
  // «Выпало 20 — отрубаете голову. Если голов много, цель получает 6d8»: двадцатка — раньше в том же абзаце
  const read = (s, before) => (TWENTY.test(s) || (!ON_HIT.test(s) && before.some((x) => TWENTY.test(x))) ? true : null);
  return !!fromDescription({ name, formulas, description }, read).limit;
}

/** Подходит ли цель; вид цели неизвестен — не подходит */
export function suits(limit, creature) {
  if (!limit) return true;
  const kind = String(creature ?? "").toLowerCase();
  if (!kind) return false;
  return limit.in ? limit.in.includes(kind) : !limit.not.includes(kind);
}
