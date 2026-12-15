import type { Config } from "../../config.js";
import type { Snapshot } from "../../state.js";
import type { Activity } from "../../presence/build.js";

export interface Scenario {
  readonly name: string;
  readonly description?: string;
  readonly config?: Partial<Config>;
  /** Base snapshot; patches apply in order at `at` offsets from scenario now. */
  readonly base?: Partial<Snapshot>;
  readonly steps: readonly ScenarioStep[];
}

export interface ScenarioStep {
  readonly at: number;
  readonly patch?: Partial<Snapshot>;
  /** Expected Discord activity after build at this time. Use null to clear. */
  readonly expect: Activity | null | "non-null";
  /** Optional field-level checks when expect is "non-null". */
  readonly expectDetails?: string;
  readonly expectStateIncludes?: string;
  readonly expectPartySize?: [number, number];
}
