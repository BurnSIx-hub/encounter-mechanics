/** 🔥 Encounter Mechanics — точка входа: настройки, кнопки, крючки. */

import {
  MODULE_ID, registerBodyClusterSettings, shedBodies, advanceAllBodies, returnAdjacentBodies, ensureBoss,
  createDefaultBodyActor, createDefaultBossActor
} from "./body-cluster.mjs";
import { installRocketBarrage } from "./rocket-barrage.mjs";
import { registerStore } from "./store.mjs";
import { EncounterMechanicsApp } from "./app.mjs";

const openApp = (tab) => EncounterMechanicsApp.open(tab);

Hooks.once("init", () => {
  registerBodyClusterSettings();
  registerStore();
});

Hooks.once("ready", () => {
  // Плитка в группе «🔥 Burn»
  Hooks.callAll("hubRegisterTile", {
    moduleId: MODULE_ID,
    title: game.i18n.localize(`${MODULE_ID}.App.Tile`),
    icon: "fa-solid fa-dice-d20",
    order: 20,
    gmOnly: true,
    onClick: () => openApp()
  });

  if (!game.user.isGM) return;
  game.encounterMechanics = {
    open: openApp, shedBodies, advanceAllBodies, returnAdjacentBodies, ensureBoss,
    createDefaultBodyActor, createDefaultBossActor, installRocketBarrage
  };
  game.modules.get(MODULE_ID).api = game.encounterMechanics;
  installRocketBarrage();
  setTimeout(() => installRocketBarrage(), 3000);
});

/* --------------------- Кнопка, если BurnHub выключен --------------------- */

Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active || !game.user.isGM) return;
  const tools = controls?.tokens?.tools;
  if (!tools) return;
  tools[MODULE_ID] = {
    name: MODULE_ID, title: `${MODULE_ID}.Controls.Open`, icon: "fas fa-dice-d20", button: true, visible: true,
    order: Object.keys(tools).length, onChange: () => openApp()
  };
});

/* --------------------- Живой пересчёт открытого окна --------------------- */

const ownerActor = (doc) => (doc?.documentName === "Actor" ? doc : doc?.actor ?? doc?.parent?.actor ?? (doc?.parent?.documentName === "Actor" ? doc.parent : null));
for (const hook of ["updateActor", "createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
  Hooks.on(hook, (doc) => EncounterMechanicsApp.onActorChanged(ownerActor(doc)));
}
Hooks.on("deleteActor", () => EncounterMechanicsApp.refresh());
Hooks.on("controlToken", () => EncounterMechanicsApp.refreshBoss());
