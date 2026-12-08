/**
 * Live deliberation status shared by every surface in one process:
 * the VS Code extension renders it in the sidebar view, the MCP server
 * exposes it as the `magi_live` tool and the HTTP `GET /live` endpoint.
 *
 * Multiple sessions run in parallel: each run is addressed by a caller-chosen
 * session id (the extension derives it from its tab, the MCP server uses an
 * `mcp-<n>` id). History belongs to the callers, not to this status channel.
 */
import { UNITS } from "./types.js";
import type { UnitId } from "./types.js";

export type LiveUnitState = "running" | "done" | "error" | "skipped";
export type LiveMode = "consult" | "plan" | "review" | "veto";

export interface LiveUnit {
  state: LiveUnitState;
  model?: string;
}

export interface LiveRun {
  /** Caller-chosen id; the extension maps it to a tab. */
  sessionId: string;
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
  /** Number of runs kept per process before the oldest is dropped. */
  error?: string;
}

const MAX_RUNS = 12;

class LiveStore {
  private runs = new Map<string, LiveRun>();
  private order: string[] = [];
  private nextId = 1;

  /** Generates an id for callers that do not have a natural session key. */
  newSessionId(): string {
    return `mcp-${this.nextId}`;
  }

  begin(
    sessionId: string,
    mode: LiveMode,
    topic: string,
    models: Record<UnitId, string>,
    participants: UnitId[] = [...UNITS],
  ): void {
    const active = new Set(participants);
    this.runs.set(sessionId, {
      sessionId,
      id: this.nextId++,
      mode,
      topic,
      startedAt: new Date().toISOString(),
      units: Object.fromEntries(
        UNITS.map((unit) => [
          unit,
          active.has(unit)
            ? { state: "running" as const, model: models[unit] }
            : { state: "skipped" as const, model: models[unit] },
        ]),
      ) as Record<UnitId, LiveUnit>,
    });
    this.order.push(sessionId);
    while (this.order.length > MAX_RUNS) {
      const dropped = this.order.shift();
      if (dropped) {
        this.runs.delete(dropped);
      }
    }
  }

  updateUnit(sessionId: string, unit: UnitId, state: LiveUnitState): void {
    const current = this.runs.get(sessionId)?.units[unit];
    if (current) {
      current.state = state;
    }
  }

  updateUnitModel(sessionId: string, unit: UnitId, model: string): void {
    const current = this.runs.get(sessionId)?.units[unit];
    if (current) {
      current.model = model;
    }
  }

  setSynthesis(sessionId: string, state: LiveUnitState): void {
    const run = this.runs.get(sessionId);
    if (run) {
      run.synthesis = state;
    }
  }

  setVerdict(sessionId: string, verdict: string): void {
    const run = this.runs.get(sessionId);
    if (run) {
      run.verdict = verdict;
    }
  }

  setError(sessionId: string, message: string): void {
    const run = this.runs.get(sessionId);
    if (run) {
      run.error = message;
    }
  }

  finish(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (run && !run.finishedAt) {
      run.finishedAt = new Date().toISOString();
    }
  }

  get(sessionId: string): LiveRun | null {
    const run = this.runs.get(sessionId);
    return run ? (structuredClone(run) as LiveRun) : null;
  }

  /** All runs, oldest first (tab order). */
  snapshots(): LiveRun[] {
    return this.order
      .map((sessionId) => this.runs.get(sessionId))
      .filter((run): run is LiveRun => Boolean(run))
      .map((run) => structuredClone(run) as LiveRun);
  }

  /** Newest run (backward-compatible single-run view). */
  snapshot(): LiveRun | null {
    const all = this.snapshots();
    return all.length > 0 ? all[all.length - 1]! : null;
  }
}

export const live = new LiveStore();
