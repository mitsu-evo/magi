/**
 * Live deliberation status shared by every surface in one process:
 * the VS Code extension renders it in the sidebar view, the MCP server
 * exposes it as the `magi_live` tool and the HTTP `GET /live` endpoint.
 *
 * Singleton by design: only the most recent (or currently running)
 * deliberation is kept — history belongs to the callers (extension
 * globalState, etc.), not to a status channel.
 */
import { UNITS } from "./types.js";
import type { UnitId } from "./types.js";

export type LiveUnitState = "running" | "done" | "error";
export type LiveMode = "consult" | "plan" | "review" | "veto";

export interface LiveUnit {
  state: LiveUnitState;
  model?: string;
}

export interface LiveRun {
  id: number;
  mode: LiveMode;
  topic: string;
  startedAt: string;
  finishedAt?: string;
  units: Record<UnitId, LiveUnit>;
  /** consult only: the integration (synthesis) step over the three units. */
  synthesis?: LiveUnitState;
  /** veto only: the final verdict string. */
  verdict?: string;
}

class LiveStore {
  private run: LiveRun | null = null;
  private nextId = 1;

  begin(mode: LiveMode, topic: string, models: Record<UnitId, string>): void {
    this.run = {
      id: this.nextId++,
      mode,
      topic,
      startedAt: new Date().toISOString(),
      units: Object.fromEntries(
        UNITS.map((unit) => [unit, { state: "running" as const, model: models[unit] }]),
      ) as Record<UnitId, LiveUnit>,
    };
  }

  updateUnit(unit: UnitId, state: LiveUnitState): void {
    const current = this.run?.units[unit];
    if (current) {
      current.state = state;
    }
  }

  setSynthesis(state: LiveUnitState): void {
    if (this.run) {
      this.run.synthesis = state;
    }
  }

  setVerdict(verdict: string): void {
    if (this.run) {
      this.run.verdict = verdict;
    }
  }

  finish(): void {
    if (this.run && !this.run.finishedAt) {
      this.run.finishedAt = new Date().toISOString();
    }
  }

  /** Deep copy so callers cannot mutate the shared state. */
  snapshot(): LiveRun | null {
    return this.run ? (structuredClone(this.run) as LiveRun) : null;
  }
}

export const live = new LiveStore();
