const MODULE_ID = "encounter-mechanics";
const BODY_FLAG = "bodyClusterBody";
const BOSS_FLAG = "bodyClusterBoss";

let app;
const tokenMoveStarts = new Map();

const DEFAULT_SETTINGS = {
  bodyActorName: "Detached Body",
  hpPerBody: 10,
  initialBodies: 20,
  shedFormula: "1d4+1",
  autoShedOnFastMove: true,
  fastMoveDistance: 6,
  bodySpeed: 3,
  returnDistance: 1,
  healOnReturn: true
};

const BODY_ACTIVITY_IDS = {
  cling: "bodyClingAct0001",
  dragDown: "bodyDragDown0001"
};

const BODY_ICONS = {
  cling: "modules/fifthpendium/assets/icons/abilities/warlock/eldritch-hand-boot-grasp-blue.webp",
  crawlingReturn: "modules/fifthpendium/assets/icons/abilities/barbarian/foot-movement-red.webp",
  dragDown: "modules/fifthpendium/assets/icons/abilities/barbarian/bola-foot-restrained.webp",
  pileInstinct: "modules/fifthpendium/assets/icons/abilities/barbarian/rage-beast-teeth.webp"
};

const BODY_ACTOR_IMAGE = `modules/${MODULE_ID}/assets/body-subjects/HPillar1.webp`;
const BODY_TOKEN_WILDCARD = `modules/${MODULE_ID}/assets/body-tokens/HPillar*.webp`;
const BODY_TOKEN_IMAGES = [
  `modules/${MODULE_ID}/assets/body-tokens/HPillar1.webp`,
  `modules/${MODULE_ID}/assets/body-tokens/HPillar2.webp`,
  `modules/${MODULE_ID}/assets/body-tokens/HPillar3.webp`
];
const BODY_TOKEN_TEXTURE_SCALE = 2;
const BODY_TOKEN_RING_SUBJECT_SCALE = 2;
const BODY_HP = 44;
const ROCKET_BARRAGE_ACTIVITY_ID = "rocketBarrage001";
const ROCKET_BARRAGE_IDENTIFIER = "rocket-barrage";
const ROCKET_BARRAGE_NAME = "Ракетный залп";
const ROCKET_BARRAGE_ICON = "modules/fifthpendium/assets/icons/abilities/gunslinger/cannonball-salvo-purple.webp";
const ROCKET_BARRAGE_ACTOR_NAMES = ["Шин Генезис", "Шин", "Shin Genesis", "Shin"];
const ROCKET_BARRAGE_WORLD_ID = "para";
const ROCKET_BARRAGE_INSTALL_VERSION = 3;
const ROCKET_BARRAGE_MISSILE_FX = "modules/jb2a_patreon/Library/Generic/Weapon_Attacks/Ranged/LaunchGrenade03_01_Regular_Orange_60ft_2800x400.webm";
const ROCKET_BARRAGE_IMPACT_FX = "modules/jb2a_patreon/Library/Generic/Explosion/ShrapnelBomb01_01_Regular_Red_800x800.webm";

let rocketBarrageInstalling = false;
const rocketBarrageAnimatedWorkflows = new Set();

const i18n = (key, data) => {
  const full = `${MODULE_ID}.${key}`;
  return data ? game.i18n.format(full, data) : game.i18n.localize(full);
};

const getProperty = foundry.utils.getProperty;
const setProperty = foundry.utils.setProperty;
const duplicate = foundry.utils.duplicate;

function setting(key) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (error) {
    console.warn(`${MODULE_ID} | Setting ${key} is not registered yet; using default.`, error);
    return DEFAULT_SETTINGS[key];
  }
}

function registerSetting(key, data) {
  game.settings.register(MODULE_ID, key, {
    scope: "world",
    config: true,
    ...data
  });
}

function openApp() {
  app ??= new EncounterMechanicsApp();
  return app.render(true);
}

function selectedToken() {
  return canvas?.tokens?.controlled?.[0] ?? null;
}

function allSceneTokens() {
  return canvas?.tokens?.placeables ?? [];
}

function tokenDistance(a, b) {
  const dx = (a.center?.x ?? (a.document.x + canvas.grid.size / 2)) - (b.center?.x ?? (b.document.x + canvas.grid.size / 2));
  const dy = (a.center?.y ?? (a.document.y + canvas.grid.size / 2)) - (b.center?.y ?? (b.document.y + canvas.grid.size / 2));
  return Math.hypot(dx, dy);
}

function gridSize() {
  return canvas?.grid?.size || canvas?.scene?.grid?.size || 100;
}

function randomBodyTokenImage() {
  return BODY_TOKEN_IMAGES[Math.floor(Math.random() * BODY_TOKEN_IMAGES.length)];
}

function defaultBodyActorName() {
  const configured = String(setting("bodyActorName") || "").trim();
  if (!configured || configured === DEFAULT_SETTINGS.bodyActorName) return i18n("DefaultBody.ActorName");
  return configured;
}

function bodyActorNameCandidates() {
  return [...new Set([
    defaultBodyActorName(),
    String(setting("bodyActorName") || "").trim(),
    i18n("DefaultBody.ActorName"),
    DEFAULT_SETTINGS.bodyActorName
  ].filter(Boolean))];
}

function findBodyActor() {
  return bodyActorNameCandidates().map((name) => game.actors.getName(name)).find(Boolean) ?? null;
}

function applyDefaultBodyTokenVisuals(tokenData) {
  tokenData.randomImg = true;
  setProperty(tokenData, "texture.src", randomBodyTokenImage());
  setProperty(tokenData, "texture.scaleX", BODY_TOKEN_TEXTURE_SCALE);
  setProperty(tokenData, "texture.scaleY", BODY_TOKEN_TEXTURE_SCALE);
  setProperty(tokenData, "ring.enabled", true);
  setProperty(tokenData, "ring.subject.scale", BODY_TOKEN_RING_SUBJECT_SCALE);
  return tokenData;
}

function getHp(actor) {
  const hp = getProperty(actor, "system.attributes.hp");
  if (!hp || typeof hp !== "object") return null;
  const value = Number(hp.value ?? 0);
  const max = Number(hp.max ?? hp.value ?? 0);
  return { value, max };
}

async function updateHp(actor, value, max) {
  const hp = getHp(actor);
  if (!hp) {
    ui.notifications.warn(i18n("Warnings.UnsupportedHp"));
    return;
  }
  const updates = {
    "system.attributes.hp.max": Math.max(1, Math.round(max)),
    "system.attributes.hp.value": Math.max(0, Math.round(value))
  };
  await actor.update(updates);
}

function getBossData(token) {
  return token?.document?.getFlag(MODULE_ID, BOSS_FLAG) ?? null;
}

async function setBossData(token, data) {
  await token.document.setFlag(MODULE_ID, BOSS_FLAG, data);
}

function getBodyData(token) {
  return token?.document?.getFlag(MODULE_ID, BODY_FLAG) ?? null;
}

function bodyTokensForBoss(bossToken) {
  if (!bossToken) return [];
  return allSceneTokens().filter((token) => {
    const data = getBodyData(token);
    return data?.bossTokenId === bossToken.id && data?.bossSceneId === canvas.scene.id;
  });
}

function findBossForBody(bodyToken) {
  const data = getBodyData(bodyToken);
  if (!data) return null;
  return allSceneTokens().find((token) => token.id === data.bossTokenId) ?? null;
}

async function ensureBoss(token) {
  if (!token?.actor) return null;
  const existing = getBossData(token);
  if (existing?.baseMaxHp) return existing;

  const hp = getHp(token.actor);
  if (!hp) {
    ui.notifications.warn(i18n("Warnings.UnsupportedHp"));
    return null;
  }

  const bodyHp = Math.max(1, Number(setting("hpPerBody")) || 10);
  const initialBodies = Math.max(0, Number(setting("initialBodies")) || 20);
  const baseMaxHp = Math.max(1, hp.max - (initialBodies * bodyHp));
  const data = {
    baseMaxHp,
    attachedBodies: initialBodies,
    destroyedBodies: 0,
    createdAt: Date.now()
  };
  await setBossData(token, data);
  await recalculateBossHp(token, data, { preserveRatio: true });
  return data;
}

async function recalculateBossHp(token, data = getBossData(token), options = {}) {
  if (!token?.actor || !data) return;
  const hp = getHp(token.actor);
  if (!hp) return;

  const bodyHp = Math.max(1, Number(setting("hpPerBody")) || 10);
  const nextMax = Math.max(1, Number(data.baseMaxHp || 1) + (Number(data.attachedBodies || 0) * bodyHp));
  let nextValue = Math.min(hp.value, nextMax);

  if (options.preserveRatio && hp.max > 0) {
    nextValue = Math.max(1, Math.round(nextMax * (hp.value / hp.max)));
  }
  if (typeof options.delta === "number") {
    nextValue = Math.max(0, Math.min(nextMax, nextValue + options.delta));
  }

  await updateHp(token.actor, nextValue, nextMax);
  await setBossData(token, data);
  app?.render(false);
}

async function shedBodies(token, count) {
  const data = await ensureBoss(token);
  if (!data) return;

  const available = Math.max(0, Number(data.attachedBodies || 0));
  const amount = Math.min(available, Math.max(1, Number(count) || 1));
  if (amount <= 0) {
    ui.notifications.info(i18n("Warnings.NoBodies"));
    return;
  }

  data.attachedBodies = available - amount;
  const hpPerBody = Math.max(1, Number(setting("hpPerBody")) || 10);
  await recalculateBossHp(token, data, { delta: -(amount * hpPerBody) });
  await spawnBodies(token, amount);

  ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ token }),
    content: i18n("Chat.Shed", { name: token.name, count: amount })
  });
}

async function spawnBodies(bossToken, count) {
  if (!canvas?.scene) return;
  const bodyActorName = defaultBodyActorName();
  const bodyActor = findBodyActor();
  if (!bodyActor) {
    ui.notifications.warn(i18n("Warnings.BodyActorMissing", { name: bodyActorName || "?" }));
    return;
  }

  const size = gridSize();
  const docs = [];
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i / Math.max(1, count)) + (Math.random() * 0.6);
    const distance = size * (1.3 + Math.random() * 1.4);
    const x = Math.round((bossToken.document.x + Math.cos(angle) * distance) / size) * size;
    const y = Math.round((bossToken.document.y + Math.sin(angle) * distance) / size) * size;
    const tokenData = duplicate(bodyActor.prototypeToken?.toObject?.() ?? {});
    tokenData.name = bodyActor.name;
    tokenData.actorId = bodyActor.id;
    tokenData.actorLink = false;
    applyDefaultBodyTokenVisuals(tokenData);
    tokenData.x = x;
    tokenData.y = y;
    tokenData.hidden = false;
    tokenData.flags = tokenData.flags || {};
    setProperty(tokenData, `flags.${MODULE_ID}.${BODY_FLAG}`, {
      bossTokenId: bossToken.id,
      bossSceneId: canvas.scene.id,
      bossActorUuid: bossToken.actor.uuid
    });
    docs.push(tokenData);
  }

  await canvas.scene.createEmbeddedDocuments("Token", docs);
}

async function returnBody(bodyToken, bossToken = findBossForBody(bodyToken)) {
  if (!bodyToken || !bossToken) return;
  const data = await ensureBoss(bossToken);
  if (!data) return;

  data.attachedBodies = Number(data.attachedBodies || 0) + 1;
  const hpPerBody = Math.max(1, Number(setting("hpPerBody")) || 10);
  const heal = setting("healOnReturn") ? hpPerBody : 0;
  await recalculateBossHp(bossToken, data, { delta: heal });
  await canvas.scene.deleteEmbeddedDocuments("Token", [bodyToken.id]);
}

async function advanceBody(bodyToken, bossToken = findBossForBody(bodyToken)) {
  if (!bodyToken || !bossToken) return;
  const size = gridSize();
  const returnPx = Math.max(0.5, Number(setting("returnDistance")) || 1) * size;
  if (tokenDistance(bodyToken, bossToken) <= returnPx) {
    await returnBody(bodyToken, bossToken);
    return;
  }

  const speedPx = Math.max(1, Number(setting("bodySpeed")) || 3) * size;
  const dx = bossToken.center.x - bodyToken.center.x;
  const dy = bossToken.center.y - bodyToken.center.y;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const step = Math.min(speedPx, dist);
  const nextX = bodyToken.document.x + (dx / dist) * step;
  const nextY = bodyToken.document.y + (dy / dist) * step;

  await bodyToken.document.update({
    x: Math.round(nextX / size) * size,
    y: Math.round(nextY / size) * size
  });
}

async function advanceAllBodies(bossToken) {
  const bodies = bodyTokensForBoss(bossToken);
  for (const body of bodies) {
    await advanceBody(body, bossToken);
  }
  app?.render(false);
}

async function createDefaultBodyActor() {
  if (!game.user.isGM) return;
  if (game.system.id !== "dnd5e") {
    ui.notifications.warn(i18n("Warnings.Dnd5eOnly"));
    return;
  }

  const name = defaultBodyActorName();
  const existing = findBodyActor();
  if (existing) {
    if (existing.name === DEFAULT_SETTINGS.bodyActorName && existing.name !== name) {
      await existing.update({ name });
    }
    await updateDefaultBodyActor(existing);
    ui.notifications.info(i18n("Warnings.BodyActorUpdated", { name: existing.name }));
    return existing;
  }

  let actor;
  try {
    actor = await Actor.create({
      name,
      type: "npc",
      img: BODY_ACTOR_IMAGE,
      system: {
        abilities: {
          str: { value: 14 },
          dex: { value: 8 },
          con: { value: 14 },
          int: { value: 3 },
          wis: { value: 10 },
          cha: { value: 5 }
        },
        attributes: {
          ac: { flat: 12, calc: "flat" },
          hp: { value: BODY_HP, max: BODY_HP },
          movement: { walk: 20, climb: 20, units: "ft" }
        },
        details: {
          type: { value: "undead", subtype: "detached body" },
          alignment: "unaligned",
          cr: 0.5,
          biography: {
            value: `<p>${i18n("DefaultBody.Biography")}</p>`
          }
        },
        traits: {
          size: "sm",
          ci: { value: ["charmed", "frightened", "poisoned"] },
          dr: { value: ["cold", "poison"] }
        }
      },
      prototypeToken: {
        name,
        actorLink: false,
        disposition: -1,
        width: 1,
        height: 1,
        randomImg: true,
        texture: { src: BODY_TOKEN_WILDCARD, scaleX: BODY_TOKEN_TEXTURE_SCALE, scaleY: BODY_TOKEN_TEXTURE_SCALE },
        ring: {
          enabled: true,
          colors: { ring: null, background: null },
          effects: 0,
          subject: { scale: BODY_TOKEN_RING_SUBJECT_SCALE, texture: null }
        }
      }
    });
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to create default body actor`, error);
    ui.notifications.error(i18n("Warnings.BodyActorCreateFailed"));
    return;
  }

  if (!actor) {
    ui.notifications.error(i18n("Warnings.BodyActorCreateFailed"));
    return;
  }

  await updateDefaultBodyActor(actor);
  ui.notifications.info(i18n("Warnings.BodyActorCreated", { name: actor.name }));
  return actor;
}

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load ${path}: ${response.status} ${response.statusText}`);
  return response.json();
}

function prepareActorCreateData(data) {
  const actorData = duplicate(data);
  delete actorData._id;
  delete actorData.folder;
  delete actorData.ownership;
  delete actorData._stats;
  actorData.items = (actorData.items ?? []).map(cleanItemData);
  actorData.effects = (actorData.effects ?? []).map(cleanActiveEffectData).filter(Boolean);
  return actorData;
}

function cleanItemData(item) {
  const itemData = duplicate(item);
  delete itemData._stats;
  itemData.effects = (itemData.effects ?? []).map(cleanActiveEffectData).filter(Boolean);
  return itemData;
}

function cleanActiveEffectData(effect) {
  if (!effect || typeof effect !== "object" || Array.isArray(effect) || !effect.name) return null;
  const effectData = duplicate(effect);
  delete effectData._stats;
  effectData.changes = Array.isArray(effectData.changes) ? effectData.changes : [];
  effectData.system = effectData.system && typeof effectData.system === "object" ? effectData.system : {};
  return effectData;
}

async function createDefaultBossActor() {
  if (!game.user.isGM) return;
  if (game.system.id !== "dnd5e") {
    ui.notifications.warn(i18n("Warnings.Dnd5eOnly"));
    return;
  }

  let actorData;
  try {
    actorData = await loadJson(`modules/${MODULE_ID}/data/yarost.json`);
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to load default boss actor data`, error);
    ui.notifications.error(i18n("Warnings.BossActorCreateFailed"));
    return;
  }

  const name = String(actorData.name || "Ярость").trim() || "Ярость";
  const existing = game.actors.getName(name);
  if (existing) {
    await updateDefaultBossActor(existing, actorData);
    ui.notifications.info(i18n("Warnings.BossActorUpdated", { name }));
    return existing;
  }

  try {
    const actor = await Actor.create(prepareActorCreateData(actorData));
    ui.notifications.info(i18n("Warnings.BossActorCreated", { name: actor.name }));
    return actor;
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to create default boss actor`, error);
    ui.notifications.error(i18n("Warnings.BossActorCreateFailed"));
  }
}

async function updateDefaultBossActor(actor, actorData) {
  const data = prepareActorCreateData(actorData);
  const items = data.items ?? [];
  const effects = data.effects ?? [];
  delete data.items;
  delete data.effects;

  await actor.update({
    img: data.img,
    system: data.system,
    prototypeToken: data.prototypeToken,
    flags: data.flags ?? {}
  });

  const existingItems = actor.items.map((item) => item.id);
  if (existingItems.length) await actor.deleteEmbeddedDocuments("Item", existingItems);
  if (items.length) await actor.createEmbeddedDocuments("Item", items);

  const existingEffects = actor.effects.map((effect) => effect.id);
  if (existingEffects.length) await actor.deleteEmbeddedDocuments("ActiveEffect", existingEffects);
  if (effects.length) await actor.createEmbeddedDocuments("ActiveEffect", effects);
}

async function updateDefaultBodyActor(actor) {
  await actor.update({
    img: BODY_ACTOR_IMAGE,
    "system.abilities.str.value": 14,
    "system.abilities.dex.value": 8,
    "system.abilities.con.value": 14,
    "system.abilities.int.value": 3,
    "system.abilities.wis.value": 10,
    "system.abilities.cha.value": 5,
    "system.attributes.ac.flat": 12,
    "system.attributes.ac.calc": "flat",
    "system.attributes.hp.value": BODY_HP,
    "system.attributes.hp.max": BODY_HP,
    "system.attributes.movement.walk": 20,
    "system.attributes.movement.climb": 20,
    "system.attributes.movement.units": "ft",
    "system.details.type.value": "undead",
    "system.details.type.subtype": "detached body",
    "system.details.alignment": "unaligned",
    "system.details.cr": 0.5,
    "system.details.biography.value": `<p>${i18n("DefaultBody.Biography")}</p>`,
    "system.traits.size": "sm",
    "system.traits.ci.value": ["charmed", "frightened", "poisoned"],
    "system.traits.dr.value": ["cold", "poison"],
    "prototypeToken.name": actor.name,
    "prototypeToken.actorLink": false,
    "prototypeToken.disposition": -1,
    "prototypeToken.width": 1,
    "prototypeToken.height": 1,
    "prototypeToken.randomImg": true,
    "prototypeToken.texture.src": BODY_TOKEN_WILDCARD,
    "prototypeToken.texture.scaleX": BODY_TOKEN_TEXTURE_SCALE,
    "prototypeToken.texture.scaleY": BODY_TOKEN_TEXTURE_SCALE,
    "prototypeToken.ring.enabled": true,
    "prototypeToken.ring.subject.scale": BODY_TOKEN_RING_SUBJECT_SCALE
  });

  try {
    const featureNames = new Set(["Cling", "CrawlingReturn", "DragDown", "PileInstinct"].map((key) => i18n(`DefaultBody.${key}.Name`)));
    const oldFeatures = actor.items.filter((item) => ["feat", "weapon"].includes(item.type) && featureNames.has(item.name)).map((item) => item.id);
    if (oldFeatures.length) await actor.deleteEmbeddedDocuments("Item", oldFeatures);
    const features = [
      defaultBodyClingAttack(),
      defaultBodyFeature("CrawlingReturn", BODY_ICONS.crawlingReturn),
      defaultBodyDragDownSave(),
      defaultBodyFeature("PileInstinct", BODY_ICONS.pileInstinct)
    ];
    await actor.createEmbeddedDocuments("Item", features);
    validateDefaultBodyActor(actor);
  } catch (error) {
    console.warn(`${MODULE_ID} | Actor was created, but default feature creation failed`, error);
  }
}

function defaultBodyFeature(key, img, system = {}) {
  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      uses: {
        spent: 0,
        max: "",
        recovery: []
      },
      ...system
    }
  };
}

function activityBase(id, key, img, activationType = "action") {
  return {
    _id: id,
    type: "attack",
    name: i18n(`DefaultBody.${key}.Name`),
    img,
    sort: 0,
    activation: { type: activationType, value: 1, condition: "", override: true },
    consumption: {
      scaling: { allowed: false, max: "" },
      spellSlot: false,
      targets: []
    },
    description: { chatFlavor: "" },
    duration: { value: null, units: "inst", special: "", concentration: false, override: false },
    effects: [],
    range: { value: null, units: "ft", reach: 5, special: "", override: true },
    target: {
      template: { count: "", contiguous: false, type: "", size: "", width: "", height: "", units: "" },
      affects: { count: "1", type: "creature", choice: false, special: "" },
      prompt: true,
      override: true
    },
    uses: { spent: 0, max: "", recovery: [] },
    visibility: {
      identifier: "",
      level: { min: null, max: null },
      requireAttunement: false,
      requireIdentification: false,
      requireMagic: false
    }
  };
}

function saveActivity(id, key, img, { dc = 12, ability = "str", damage = "1d4 + 2", damageType = "bludgeoning" } = {}) {
  const activity = activityBase(id, key, img);
  activity.type = "save";
  activity.activation = { type: "action", value: 1, condition: "", override: true };
  activity.damage = {
    onSave: "none",
    parts: [damagePart(damage, damageType)]
  };
  activity.save = {
    ability: [ability],
    dc: {
      calculation: "",
      formula: String(dc)
    }
  };
  delete activity.attack;
  return activity;
}

function damagePart(formula, type) {
  const parsed = String(formula).match(/^\s*(\d+)d(\d+)(?:\s*([+-])\s*(\d+|@\w+))?\s*$/i);
  if (!parsed) {
    return {
      number: null,
      denomination: null,
      bonus: "",
      types: [type],
      custom: { enabled: true, formula },
      scaling: { mode: "", number: null, formula: "" }
    };
  }
  return {
    number: Number(parsed[1]),
    denomination: Number(parsed[2]),
    bonus: parsed[3] ? `${parsed[3] === "-" ? "-" : ""}${parsed[4]}` : "",
    types: [type],
    custom: { enabled: false, formula: "" },
    scaling: { mode: "", number: null, formula: "" }
  };
}

function defaultBodyClingAttack() {
  const key = "Cling";
  const img = BODY_ICONS.cling;
  const id = BODY_ACTIVITY_IDS.cling;
  const activity = activityBase(id, key, img);
  activity.attack = {
    ability: "str",
    bonus: "",
    critical: { threshold: null },
    flat: false,
    type: { value: "melee", classification: "weapon" }
  };
  activity.damage = {
    critical: { bonus: "" },
    includeBase: false,
    parts: [damagePart("2d6 + 4", "bludgeoning")]
  };

  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      activities: {
        [id]: activity
      },
      activation: { type: "action", cost: 1, condition: "" },
      actionType: "mwak",
      ability: "str",
      attack: { bonus: "", flat: false },
      damage: { parts: [["2d6 + 4", "bludgeoning"]], versatile: "" },
      range: { value: 5, long: null, units: "ft" },
      target: { value: 1, width: null, units: "", type: "creature" },
      uses: { spent: 0, max: "", recovery: [] }
    }
  };
}

function defaultBodyDragDownSave() {
  const key = "DragDown";
  const img = BODY_ICONS.dragDown;
  const id = BODY_ACTIVITY_IDS.dragDown;
  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      activities: {
        [id]: saveActivity(id, key, img, { dc: 12, ability: "str", damage: "2d4 + 4", damageType: "bludgeoning" })
      },
      activation: { type: "action", cost: 1, condition: "" },
      save: { ability: "str", dc: 12, scaling: "flat" },
      damage: { parts: [["2d4 + 4", "bludgeoning"]], versatile: "" },
      uses: { spent: 0, max: "", recovery: [] }
    }
  };
}

function validateDefaultBodyActor(actor) {
  const items = actor.items.filter(() => true);
  const expected = [
    BODY_ACTIVITY_IDS.cling,
    BODY_ACTIVITY_IDS.dragDown
  ];
  const missing = expected.filter((id) => !items.some((item) => item.system?.activities?.has?.(id)));
  if (missing.length) {
    console.warn(`${MODULE_ID} | Default body actor is missing activities`, {
      actor: actor.name,
      missing
    });
  }
  for (const item of items) {
    const activities = item.system?.activities;
    if (!activities?.size) continue;
    for (const activity of activities) {
      if (!/^[A-Za-z0-9]{16}$/.test(activity.id)) {
        console.warn(`${MODULE_ID} | Activity has an invalid ID`, {
          actor: actor.name,
          item: item.name,
          activity: activity.id
        });
      }
    }
  }
}

async function returnAdjacentBodies(bossToken) {
  const size = gridSize();
  const returnPx = Math.max(0.5, Number(setting("returnDistance")) || 1) * size;
  const bodies = bodyTokensForBoss(bossToken).filter((body) => tokenDistance(body, bossToken) <= returnPx);
  for (const body of bodies) {
    await returnBody(body, bossToken);
  }
  app?.render(false);
}

function rollShedCount() {
  const formula = String(setting("shedFormula") || "1d4+1");
  try {
    return Math.max(1, Math.round(new Roll(formula).evaluateSync({ maximize: false }).total));
  } catch (error) {
    console.warn(`${MODULE_ID} | Bad shed formula`, error);
    return 2;
  }
}

class EncounterMechanicsApp extends Application {
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "encounter-mechanics-app",
      title: i18n("App.Title"),
      template: `modules/${MODULE_ID}/templates/app.hbs`,
      width: 430,
      height: "auto",
      resizable: true,
      classes: ["encounter-mechanics"]
    });
  }

  getData() {
    const token = selectedToken();
    const bossData = getBossData(token);
    const hp = token?.actor ? getHp(token.actor) : null;
    return {
      isGM: game.user.isGM,
      hasScene: Boolean(canvas?.scene),
      selectedName: token?.name ?? i18n("App.NoSelection"),
      selectedUuid: token?.document?.uuid ?? "",
      isBoss: Boolean(bossData),
      hpValue: hp?.value ?? "-",
      hpMax: hp?.max ?? "-",
    attachedBodies: bossData?.attachedBodies ?? 0,
      detachedBodies: token ? bodyTokensForBoss(token).length : 0,
      destroyedBodies: bossData?.destroyedBodies ?? 0,
      baseMaxHp: bossData?.baseMaxHp ?? "-",
      settings: {
        bodyActorName: defaultBodyActorName(),
        hpPerBody: setting("hpPerBody"),
        initialBodies: setting("initialBodies"),
        shedFormula: setting("shedFormula"),
        autoShedOnFastMove: setting("autoShedOnFastMove"),
        fastMoveDistance: setting("fastMoveDistance"),
        bodySpeed: setting("bodySpeed"),
        returnDistance: setting("returnDistance"),
        healOnReturn: setting("healOnReturn"),
        canCreateDefaultActor: game.system.id === "dnd5e"
      }
    };
  }

  activateListeners(html) {
    super.activateListeners(html);
    html.find("[data-action='bind-boss']").on("click", () => this._withBoss((token) => ensureBoss(token)));
    html.find("[data-action='dash']").on("click", () => this._withBoss((token) => shedBodies(token, rollShedCount())));
    html.find("[data-action='shed-one']").on("click", () => this._withBoss((token) => shedBodies(token, 1)));
    html.find("[data-action='spawn-one']").on("click", () => this._withBoss((token) => spawnBodies(token, 1)));
    html.find("[data-action='advance']").on("click", () => this._withBoss((token) => advanceAllBodies(token)));
    html.find("[data-action='return-adjacent']").on("click", () => this._withBoss((token) => returnAdjacentBodies(token)));
    html.find("[data-action='recalc']").on("click", () => this._withBoss((token) => recalculateBossHp(token)));
    html.find("[data-action='reset']").on("click", () => this._resetBoss());
    html.find("[data-action='open-settings']").on("click", () => game.settings.sheet.render(true));
    html.find("[data-action='create-body-actor']").on("click", async () => {
      await createDefaultBodyActor();
      this.render(false);
    });
    html.find("[data-action='create-boss-actor']").on("click", async () => {
      await createDefaultBossActor();
      this.render(false);
    });
  }

  async _withBoss(callback) {
    const token = selectedToken();
    if (!token) {
      ui.notifications.warn(i18n("Warnings.SelectBoss"));
      return;
    }
    await callback(token);
    this.render(false);
  }

  async _resetBoss() {
    const token = selectedToken();
    if (!token) {
      ui.notifications.warn(i18n("Warnings.SelectBoss"));
      return;
    }
    await token.document.unsetFlag(MODULE_ID, BOSS_FLAG);
    ui.notifications.info(i18n("Warnings.ResetDone"));
    this.render(false);
  }
}

function addSceneControl(controls) {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn
  if (!game.user.isGM) return; // без BurnHub — своя кнопка (как раньше, только ГМ)
  const tool = {
    name: "encounter-mechanics",
    title: i18n("Controls.Open"),
    icon: "fas fa-dice-d20",
    button: true,
    visible: true,
    onChange: () => openApp(),
    onClick: () => openApp()
  };

  if (Array.isArray(controls)) {
    const tokenControl = controls.find((control) => control.name === "token" || control.name === "tokens");
    if (!tokenControl) return;
    if (Array.isArray(tokenControl.tools)) tokenControl.tools.push(tool);
    else {
      tokenControl.tools = tokenControl.tools ?? {};
      tokenControl.tools[tool.name] = tool;
    }
    return;
  }

  const tokenControl = controls?.tokens ?? controls?.token;
  if (!tokenControl) return;
  tokenControl.tools = tokenControl.tools ?? {};
  if (Array.isArray(tokenControl.tools)) tokenControl.tools.push(tool);
  else tokenControl.tools[tool.name] = tool;
}

Hooks.once("init", () => {
  registerSetting("bodyActorName", {
    name: i18n("Settings.BodyActorName.Name"),
    hint: i18n("Settings.BodyActorName.Hint"),
    type: String,
    default: DEFAULT_SETTINGS.bodyActorName
  });
  registerSetting("hpPerBody", {
    name: i18n("Settings.HpPerBody.Name"),
    hint: i18n("Settings.HpPerBody.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.hpPerBody
  });
  registerSetting("initialBodies", {
    name: i18n("Settings.InitialBodies.Name"),
    hint: i18n("Settings.InitialBodies.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.initialBodies
  });
  registerSetting("shedFormula", {
    name: i18n("Settings.ShedFormula.Name"),
    hint: i18n("Settings.ShedFormula.Hint"),
    type: String,
    default: DEFAULT_SETTINGS.shedFormula
  });
  registerSetting("autoShedOnFastMove", {
    name: i18n("Settings.AutoShedOnFastMove.Name"),
    hint: i18n("Settings.AutoShedOnFastMove.Hint"),
    type: Boolean,
    default: DEFAULT_SETTINGS.autoShedOnFastMove
  });
  registerSetting("fastMoveDistance", {
    name: i18n("Settings.FastMoveDistance.Name"),
    hint: i18n("Settings.FastMoveDistance.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.fastMoveDistance
  });
  registerSetting("bodySpeed", {
    name: i18n("Settings.BodySpeed.Name"),
    hint: i18n("Settings.BodySpeed.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.bodySpeed
  });
  registerSetting("returnDistance", {
    name: i18n("Settings.ReturnDistance.Name"),
    hint: i18n("Settings.ReturnDistance.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.returnDistance
  });
  registerSetting("healOnReturn", {
    name: i18n("Settings.HealOnReturn.Name"),
    hint: i18n("Settings.HealOnReturn.Hint"),
    type: Boolean,
    default: DEFAULT_SETTINGS.healOnReturn
  });
});

Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  game.encounterMechanics = {
    open: () => openApp(),
    shedBodies,
    advanceAllBodies,
    returnAdjacentBodies,
    ensureBoss,
    createDefaultBodyActor,
    createDefaultBossActor,
    installRocketBarrage
  };
  game.modules.get(MODULE_ID).api = game.encounterMechanics;
  installRocketBarrage();
  foundry.utils.sleep(3000).then(() => installRocketBarrage());
  console.log(`${MODULE_ID} | Ready`);
});

Hooks.on("getSceneControlButtons", addSceneControl);

Hooks.on("renderActorSheet", (sheet) => {
  const actor = sheet?.actor ?? sheet?.document;
  if (isRocketBarrageTargetActor(actor)) installRocketBarrage(actor);
});

Hooks.on("renderActorSheetV2", (sheet) => {
  const actor = sheet?.actor ?? sheet?.document;
  if (isRocketBarrageTargetActor(actor)) installRocketBarrage(actor);
});

Hooks.on("midi-qol.preItemRollV2", ({ workflow } = {}) => {
  playRocketBarrageAnimation(workflow);
});

Hooks.on("midi-qol.RollComplete", (workflow) => {
  playRocketBarrageAnimation(workflow);
});

Hooks.on("preUpdateToken", (document, changes) => {
  if (!game.user.isGM) return;
  if (!Number.isFinite(changes.x) && !Number.isFinite(changes.y)) return;
  tokenMoveStarts.set(document.id, { x: Number(document.x || 0), y: Number(document.y || 0) });
});

Hooks.on("updateToken", async (document, changes) => {
  if (game.user.isGM && canvas?.ready && setting("autoShedOnFastMove") && getBossData(document.object)) {
    const moved = Number.isFinite(changes.x) || Number.isFinite(changes.y);
    if (moved) {
      const start = tokenMoveStarts.get(document.id) ?? { x: Number(document.x || 0), y: Number(document.y || 0) };
      tokenMoveStarts.delete(document.id);
      const oldX = Number(start.x || 0);
      const oldY = Number(start.y || 0);
      const newX = Number(changes.x ?? document.x);
      const newY = Number(changes.y ?? document.y);
      const distance = Math.hypot(newX - oldX, newY - oldY);
      const threshold = Math.max(1, Number(setting("fastMoveDistance")) || 6) * gridSize();
      if (distance >= threshold) {
        await shedBodies(document.object, rollShedCount());
      }
    }
  }
  if (app?.rendered) app.render(false);
});

Hooks.on("combatTurn", async (combat) => {
  if (!game.user.isGM || !canvas?.scene) return;
  const token = canvas.tokens.get(combat.current?.tokenId);
  if (!token || !getBodyData(token)) return;
  await advanceBody(token);
});

async function installRocketBarrage(preferredActor = null) {
  if (!game.user?.isGM) return null;
  if (game.world?.id !== ROCKET_BARRAGE_WORLD_ID) return null;
  if (rocketBarrageInstalling) return null;

  const actor = findRocketBarrageActor(preferredActor);
  if (!actor) {
    console.warn(`${MODULE_ID} | ${ROCKET_BARRAGE_NAME}: target actor was not found.`, {
      expectedNames: ROCKET_BARRAGE_ACTOR_NAMES,
      loadedActors: game.actors?.map?.((actor) => actor.name)
    });
    return null;
  }

  rocketBarrageInstalling = true;
  try {
    const itemData = rocketBarrageItemData();
    const existing = actor.items.find((item) => item.system?.identifier === ROCKET_BARRAGE_IDENTIFIER || item.name === ROCKET_BARRAGE_NAME);

    if (existing) {
      if (existing.getFlag(MODULE_ID, "rocketBarrageVersion") === ROCKET_BARRAGE_INSTALL_VERSION) return existing;
      await existing.update(itemData);
      console.info(`${MODULE_ID} | Updated ${ROCKET_BARRAGE_NAME} for ${actor.name}`);
      return existing;
    }

    const [created] = await actor.createEmbeddedDocuments("Item", [itemData]);
    ui.notifications.info(`Добавлен навык "${ROCKET_BARRAGE_NAME}" для ${actor.name}.`);
    console.info(`${MODULE_ID} | Created ${ROCKET_BARRAGE_NAME} for ${actor.name}`);
    actor.sheet?.render?.(false);
    return created;
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to install ${ROCKET_BARRAGE_NAME}`, error);
    ui.notifications.error(`Не удалось добавить "${ROCKET_BARRAGE_NAME}". Подробности в консоли.`);
    return null;
  } finally {
    rocketBarrageInstalling = false;
  }
}

function findRocketBarrageActor(preferredActor = null) {
  if (isRocketBarrageTargetActor(preferredActor)) return preferredActor;

  for (const name of ROCKET_BARRAGE_ACTOR_NAMES) {
    const actor = game.actors?.getName?.(name);
    if (actor) return actor;
  }

  const targets = ROCKET_BARRAGE_ACTOR_NAMES.map(normalizeRocketBarrageName);
  return game.actors?.find?.((actor) => {
    const normalized = normalizeRocketBarrageName(actor.name);
    return targets.some((target) => normalized === target || normalized.includes(target));
  }) ?? null;
}

function isRocketBarrageTargetActor(actor) {
  if (!actor) return false;
  const normalized = normalizeRocketBarrageName(actor.name);
  return ROCKET_BARRAGE_ACTOR_NAMES
    .map(normalizeRocketBarrageName)
    .some((target) => normalized === target || normalized.includes(target));
}

function normalizeRocketBarrageName(name) {
  return String(name || "").toLocaleLowerCase("ru-RU").replace(/\s+/g, " ").trim();
}

function rocketBarrageItemData() {
  return {
    name: ROCKET_BARRAGE_NAME,
    type: "feat",
    img: ROCKET_BARRAGE_ICON,
    system: {
      description: {
        value: [
          "<p><strong>Ракетный залп.</strong> Шин выбирает точку в пределах 120 футов. ",
          "Каждое существо в сфере радиусом 20 футов должно совершить спасбросок Ловкости Сл 16.</p>",
          "<p><strong>Провал:</strong> цель получает 6d6 огненного урона и 3d6 дробящего урона от осколков. ",
          "<strong>Успех:</strong> половину этого урона.</p>",
          "<p><em>Анимация:</em> несколько снарядов JB2A Launch Grenade с финальным взрывом Shrapnel Bomb.</p>"
        ].join(""),
        chat: "<p>Шин выпускает ракетный залп.</p>"
      },
      source: { custom: "Encounter Mechanics" },
      identifier: ROCKET_BARRAGE_IDENTIFIER,
      type: { value: "feat", subtype: "" },
      activities: {
        [ROCKET_BARRAGE_ACTIVITY_ID]: rocketBarrageActivity()
      },
      activation: { type: "action", cost: 1, condition: "" },
      target: { value: 20, width: null, units: "ft", type: "sphere" },
      range: { value: 120, long: null, units: "ft" },
      save: { ability: "dex", dc: 16, scaling: "flat" },
      damage: {
        parts: [
          ["6d6", "fire"],
          ["3d6", "bludgeoning"]
        ],
        versatile: ""
      },
      uses: { spent: 0, max: "", recovery: [] },
      properties: [],
      requirements: "",
      advancement: {},
      cover: null,
      crewed: false,
      enchant: {},
      prerequisites: { level: null, repeatable: false, items: [] }
    },
    effects: [],
    flags: {
      [MODULE_ID]: {
        installedBy: "main.mjs",
        identifier: ROCKET_BARRAGE_IDENTIFIER,
        rocketBarrageVersion: ROCKET_BARRAGE_INSTALL_VERSION
      },
      "midi-qol": {
        rollAttackPerTarget: "default",
        removeAttackDamageButtons: "default",
        itemCondition: "",
        reactionCondition: "",
        otherCondition: "",
        effectCondition: ""
      },
      midiProperties: {
        autoFailFriendly: false,
        autoSaveFriendly: false,
        magicdam: false,
        magiceffect: false,
        noConcentrationCheck: false,
        toggleEffect: false,
        ignoreTotalCover: false
      },
      autoanimations: rocketBarrageAutoAnimationsFlags()
    }
  };
}

function rocketBarrageActivity() {
  return {
    _id: ROCKET_BARRAGE_ACTIVITY_ID,
    type: "save",
    name: ROCKET_BARRAGE_NAME,
    img: ROCKET_BARRAGE_ICON,
    sort: 0,
    activation: { type: "action", value: 1, condition: "", override: true },
    consumption: {
      scaling: { allowed: false, max: "" },
      spellSlot: false,
      targets: []
    },
    description: {
      chatFlavor: "Ракеты накрывают выбранную область."
    },
    duration: { value: null, units: "inst", special: "", concentration: false, override: false },
    effects: [],
    range: { value: 120, units: "ft", reach: null, special: "", override: true },
    target: {
      template: { count: "", contiguous: false, type: "sphere", size: "20", width: "", height: "", units: "ft" },
      affects: { count: "", type: "creature", choice: false, special: "" },
      prompt: true,
      override: true
    },
    uses: { spent: 0, max: "", recovery: [] },
    damage: {
      onSave: "half",
      parts: [
        damagePart("6d6", "fire"),
        damagePart("3d6", "bludgeoning")
      ]
    },
    save: {
      ability: ["dex"],
      dc: { calculation: "", formula: "16" }
    },
    visibility: {
      identifier: "",
      level: { min: null, max: null },
      requireAttunement: false,
      requireIdentification: false,
      requireMagic: false
    },
    midiProperties: { ignoreTraits: [] }
  };
}

function rocketBarrageAutoAnimationsFlags() {
  return {
    id: "rocket-barrage-aa",
    label: ROCKET_BARRAGE_NAME,
    menu: "range",
    isEnabled: true,
    isCustomized: true,
    fromAmmo: false,
    version: 5,
    macro: { enable: false, playWhen: "0" },
    primary: {
      video: {
        dbSection: "range",
        menuType: "weapon",
        animation: "grenadelaunch",
        variant: "03",
        color: "orange",
        enableCustom: true,
        customPath: ROCKET_BARRAGE_MISSILE_FX
      },
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 },
      options: {
        contrast: 0,
        delay: 0,
        elevation: 1000,
        isWait: false,
        opacity: 1,
        playbackRate: 1.15,
        repeat: 5,
        repeatDelay: 140,
        saturate: 0,
        size: 1,
        tint: false,
        tintColor: "#FFFFFF",
        zIndex: 1
      }
    },
    secondary: {
      enable: true,
      video: {
        dbSection: "static",
        menuType: "spell",
        animation: "explosion",
        variant: "05",
        color: "orange",
        enableCustom: true,
        customPath: ROCKET_BARRAGE_IMPACT_FX
      },
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 },
      options: {
        addTokenWidth: false,
        anchor: "0.5",
        contrast: 0,
        delay: 650,
        elevation: 1000,
        fadeIn: 100,
        fadeOut: 500,
        isMasked: false,
        isRadius: true,
        isWait: false,
        opacity: 1,
        repeat: 1,
        repeatDelay: 250,
        saturate: 0,
        size: 2.25,
        tint: false,
        tintColor: "#FFFFFF",
        zIndex: 2
      }
    },
    source: { enable: false },
    target: { enable: false },
    soundOnly: {
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 }
    },
    levels3d: {
      type: "explosion",
      data: {
        color01: "#ff8a00",
        color02: "#3a1a00",
        spritePath: "modules/levels-3d-preview/assets/particles/emberssmall.png"
      },
      sound: { enable: false },
      secondary: { enable: false }
    }
  };
}

async function playRocketBarrageAnimation(workflow) {
  if (!workflow || !game.user?.isGM) return;
  if (workflow.item?.system?.identifier !== ROCKET_BARRAGE_IDENTIFIER && workflow.item?.name !== ROCKET_BARRAGE_NAME) return;
  if (!game.modules.get("sequencer")?.active || typeof Sequence !== "function") {
    console.warn(`${MODULE_ID} | Sequencer is not active, ${ROCKET_BARRAGE_NAME} animation skipped.`);
    return;
  }

  const workflowId = workflow.id ?? workflow.uuid ?? `${workflow.item?.uuid}-${workflow.actor?.uuid}-${Date.now()}`;
  if (rocketBarrageAnimatedWorkflows.has(workflowId)) return;

  const source = workflow.token ?? canvas?.tokens?.controlled?.[0] ?? workflow.actor?.getActiveTokens?.()[0];
  const target = rocketBarrageTargetLocation(workflow);
  if (!source || !target) return;

  rocketBarrageAnimatedWorkflows.add(workflowId);
  foundry.utils.sleep(10000).then(() => rocketBarrageAnimatedWorkflows.delete(workflowId));

  try {
    const sequence = new Sequence();
    for (let i = 0; i < 5; i += 1) {
      sequence
        .effect()
        .file(ROCKET_BARRAGE_MISSILE_FX)
        .atLocation(source)
        .stretchTo(rocketBarrageOffsetTarget(target, i))
        .delay(i * 130)
        .playbackRate(1.15)
        .zIndex(2);
    }

    sequence
      .effect()
      .file(ROCKET_BARRAGE_IMPACT_FX)
      .atLocation(target)
      .delay(780)
      .scale(2.25)
      .zIndex(3);

    await sequence.play();
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to play ${ROCKET_BARRAGE_NAME} animation`, error);
  }
}

function rocketBarrageTargetLocation(workflow) {
  const template = workflow.template?.object ?? workflow.template ?? null;
  const templateDocument = template?.document ?? template;
  if (Number.isFinite(templateDocument?.x) && Number.isFinite(templateDocument?.y)) {
    return { x: templateDocument.x, y: templateDocument.y };
  }

  const target = workflow.targets?.first?.() ?? workflow.hitTargets?.first?.() ?? workflow.failedSaves?.first?.();
  if (target) return target;

  return null;
}

function rocketBarrageOffsetTarget(target, index) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return target;
  const size = gridSize();
  const offsets = [
    { x: 0, y: 0 },
    { x: -0.35, y: 0.2 },
    { x: 0.4, y: -0.25 },
    { x: -0.15, y: -0.4 },
    { x: 0.3, y: 0.35 }
  ];
  const offset = offsets[index % offsets.length];
  return {
    x: target.x + (offset.x * size),
    y: target.y + (offset.y * size)
  };
}

// ─── BurnHub tile (необязательная интеграция: без хаба вызов уходит в никуда) ───
Hooks.once("ready", () => {
  Hooks.callAll("hubRegisterTile", {
    moduleId: "encounter-mechanics",
    title: "Энкаунтеры",
    icon: "fa-solid fa-dice-d20",
    order: 20,
    gmOnly: true,
    onClick: () => openApp()
  });
});
