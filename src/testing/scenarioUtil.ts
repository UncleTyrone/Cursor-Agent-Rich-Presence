import { build } from "../presence/build.js";
import type { Config } from "../config.js";
import { config as defaultConfig, now as fixtureNow, snapshot } from "./fixtures.js";
import type { Scenario } from "./scenarios/types.js";
import type { Activity } from "../presence/build.js";
import type { Snapshot } from "../state.js";

function mergeConfig(partial?: Partial<Config>): Config {
  if (!partial) return defaultConfig;
  return {
    ...defaultConfig,
    ...partial,
    claudeCode: { ...defaultConfig.claudeCode, ...partial.claudeCode },
    privacy: { ...defaultConfig.privacy, ...partial.privacy },
    activity: { ...defaultConfig.activity, ...partial.activity },
    templates: {
      ...defaultConfig.templates,
      ...partial.templates,
      editing: { ...defaultConfig.templates.editing, ...partial.templates?.editing },
      idle: { ...defaultConfig.templates.idle, ...partial.templates?.idle },
      claudeCode: { ...defaultConfig.templates.claudeCode, ...partial.templates?.claudeCode },
      cursorAi: { ...defaultConfig.templates.cursorAi, ...partial.templates?.cursorAi },
    },
  };
}

/** Apply all steps and return the final built activity. */
export function runScenarioToPayload(scenario: Scenario): Activity | null {
  const cfg = mergeConfig(scenario.config);
  let snap: Snapshot = snapshot(scenario.base ?? {});
  let last: Activity | null = null;
  for (const step of scenario.steps) {
    if (step.patch) snap = { ...snap, ...step.patch };
    last = build(snap, cfg, fixtureNow + step.at);
  }
  return last;
}
