import type { ActivityCategory } from "./agent/types.js";

/** Per-category presence toggles. Independent of privacy.mode. */
export type ActivityShowConfig = Readonly<Record<ActivityCategory, boolean>> & {
  readonly model: boolean;
  readonly tokens: boolean;
  readonly workspace: boolean;
  readonly file: boolean;
  readonly git: boolean;
};

const DEFAULT_ACTIVITY: ActivityShowConfig = {
  shell: true,
  read: true,
  write: true,
  search: true,
  mcp: true,
  task: true,
  tab: true,
  thinking: true,
  other: true,
  model: true,
  tokens: true,
  workspace: true,
  file: true,
  git: true,
};

export function defaultActivityShow(): ActivityShowConfig {
  return { ...DEFAULT_ACTIVITY };
}
