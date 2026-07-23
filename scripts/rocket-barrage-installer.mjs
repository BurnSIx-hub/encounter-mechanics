Hooks.once("ready", () => {
  if (!game.user?.isGM) return;
  foundry.utils.sleep(1000).then(() => game.encounterMechanics?.installRocketBarrage?.());
});

Hooks.on("renderActorSheet", () => {
  if (!game.user?.isGM) return;
  game.encounterMechanics?.installRocketBarrage?.();
});

Hooks.on("renderActorSheetV2", () => {
  if (!game.user?.isGM) return;
  game.encounterMechanics?.installRocketBarrage?.();
});
