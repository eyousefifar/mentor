import type { DbHandle } from "../db/client";
import { listActiveFacts, type MemoryFactRow } from "../db/repositories/memory-facts";
import { boundaryViolates } from "./similarity";

/**
 * docs/05: "Boundaries act as hard filters on retrieval and synthesis, not
 * just prompt text." docs/08: applied before retrieval and again before
 * synthesis. The filter is code (boundaryViolates over restricted terms),
 * never prompt-only, and it loads straight from the truth tables so it
 * works even when the injection block build degraded.
 */

/** Active boundary facts (type=boundary, docs/05). */
export function loadBoundaryFacts(handle: DbHandle): MemoryFactRow[] {
  return listActiveFacts(handle).filter((fact) => fact.type === "boundary");
}

export interface BoundaryFilterResult<T> {
  kept: T[];
  /** indexes into the input array of the dropped items */
  droppedIndexes: number[];
}

/**
 * Hard filter: drop every item whose text violates any boundary fact
 * (shares >= 2 restricted terms with the boundary, docs/08). No boundaries
 * means a pass-through, not a drop.
 */
export function applyBoundaryFilters<T>(
  items: T[],
  boundaries: MemoryFactRow[],
  textOf: (item: T) => string,
): BoundaryFilterResult<T> {
  if (boundaries.length === 0) return { kept: items, droppedIndexes: [] };
  const kept: T[] = [];
  const droppedIndexes: number[] = [];
  for (let index = 0; index < items.length; index++) {
    const text = textOf(items[index]);
    if (boundaries.some((boundary) => boundaryViolates(text, boundary.content))) {
      droppedIndexes.push(index);
      continue;
    }
    kept.push(items[index]);
  }
  return { kept, droppedIndexes };
}
