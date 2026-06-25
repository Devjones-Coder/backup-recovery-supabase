import type { StateRepository } from "../repositories/state-repository";
import type { PersistedState } from "../types/app";

export class StateService {
  public constructor(private readonly repository: StateRepository) {}

  public getState(): PersistedState {
    return this.repository.getState();
  }

  public update(patch: Partial<PersistedState>): PersistedState {
    const current = this.repository.getState();
    const next = { ...current, ...patch };
    this.repository.saveState(next);
    return next;
  }
}
