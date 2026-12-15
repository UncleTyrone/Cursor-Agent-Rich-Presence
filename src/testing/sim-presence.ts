/**
 * Print the Discord payload for a named scenario or a snapshot JSON file.
 *
 *   npm run sim -- --scenario editing
 *   npm run sim -- --scenario cursor-agent-parallel
 */
import { readFileSync } from "node:fs";
import { build } from "../presence/build.js";
import { config, now, snapshot } from "./fixtures.js";
import { scenarios } from "./scenarios/catalog.js";
import { runScenarioToPayload } from "./scenarioUtil.js";

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const scenarioName = flag("--scenario");
const fixturePath = flag("--fixture");

if (scenarioName) {
  const scenario = scenarios.find((s) => s.name === scenarioName);
  if (!scenario) {
    console.error(`Unknown scenario: ${scenarioName}`);
    console.error(`Available: ${scenarios.map((s) => s.name).join(", ")}`);
    process.exit(1);
  }
  const payload = runScenarioToPayload(scenario);
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

if (fixturePath) {
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const snap = snapshot(raw as never);
  console.log(JSON.stringify(build(snap, config, now), null, 2));
  process.exit(0);
}

console.log(`Usage:
  npm run sim -- --scenario <name>
  npm run sim -- --fixture <snapshot.json>

Scenarios:
${scenarios.map((s) => `  - ${s.name}`).join("\n")}
`);
process.exit(1);
