/**
 * CLI scenario runner — no Cursor / Discord required.
 * Usage: npx tsx src/testing/run-scenarios.ts
 */
import { strict as assert } from "node:assert";
import { build } from "../presence/build.js";
import { config as defaultConfig, now as fixtureNow, snapshot } from "./fixtures.js";
import { MockDiscord } from "./mockDiscord.js";
import { scenarios } from "./scenarios/catalog.js";
import type { Config } from "../config.js";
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

let failed = 0;

for (const scenario of scenarios) {
  const cfg = mergeConfig(scenario.config);
  let snap: Snapshot = snapshot(scenario.base ?? {});
  const mock = new MockDiscord(() => fixtureNow);

  try {
    for (const step of scenario.steps) {
      if (step.patch) snap = { ...snap, ...step.patch };
      const at = fixtureNow + step.at;
      const activity = build(snap, cfg, at);
      mock.setActivity(activity);
      mock.tick(at);

      if (step.expect === "non-null") {
        assert.ok(activity, `${scenario.name}: expected non-null activity`);
      } else if (step.expect === null) {
        assert.equal(activity, null, `${scenario.name}: expected null`);
      } else {
        assert.deepEqual(activity, step.expect, `${scenario.name}: payload mismatch`);
      }

      if (step.expectDetails !== undefined) {
        assert.equal(activity?.details, step.expectDetails, `${scenario.name}: details`);
      }
      if (step.expectStateIncludes !== undefined) {
        assert.ok(
          activity?.state?.includes(step.expectStateIncludes),
          `${scenario.name}: state should include ${step.expectStateIncludes}, got ${activity?.state}`,
        );
      }
      if (step.expectPartySize !== undefined) {
        assert.deepEqual(activity?.party?.size, step.expectPartySize, `${scenario.name}: party`);
      }
    }
    console.log(`ok - ${scenario.name}`);
  } catch (error) {
    failed++;
    console.error(`not ok - ${scenario.name}`);
    console.error(error);
  }
}

if (failed > 0) {
  console.error(`\n${failed} scenario(s) failed`);
  process.exit(1);
}
console.log(`\n${scenarios.length} scenarios passed`);
