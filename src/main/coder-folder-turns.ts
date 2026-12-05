import { isAbsolute, relative, resolve } from "node:path";
import { Deferred, Effect } from "effect";

interface FolderTurn {
  folder: string;
  started: boolean;
  gate: Deferred.Deferred<void>;
}

export function foldersOverlap(left: string, right: string): boolean {
  const inside = (parent: string, child: string) => {
    const path = relative(parent, child);
    return path === "" || (!path.startsWith("..") && !isAbsolute(path));
  };
  return inside(left, right) || inside(right, left);
}

export class CoderFolderTurns {
  readonly #turns: FolderTurn[] = [];

  waiting(folder: string): boolean {
    const target = resolve(folder);
    return this.#turns.some((turn) => foldersOverlap(turn.folder, target));
  }

  take<A, E, R>(folder: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      const turn: FolderTurn = { folder: resolve(folder), started: false, gate: Deferred.makeUnsafe<void>() };
      this.#turns.push(turn);
      this.#wake();
      return Deferred.await(turn.gate).pipe(
        Effect.andThen(work),
        Effect.ensuring(
          Effect.sync(() => {
            const index = this.#turns.indexOf(turn);
            if (index >= 0) this.#turns.splice(index, 1);
            this.#wake();
          }),
        ),
      );
    });
  }

  #wake(): void {
    this.#turns.forEach((turn, index) => {
      if (turn.started) return;
      if (this.#turns.slice(0, index).some((earlier) => foldersOverlap(earlier.folder, turn.folder))) return;
      turn.started = true;
      Deferred.doneUnsafe(turn.gate, Effect.void);
    });
  }
}
