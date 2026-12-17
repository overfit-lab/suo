import { isDeepStrictEqual } from "node:util";

// A trace marker every third consecutive occurrence, never an execution gate.
export function repetition<T>() {
  let previous: T | undefined;
  let count = 0;
  return (current: T) => {
    count = isDeepStrictEqual(previous, current) ? count + 1 : 1;
    previous = current;
    if (count === 3) {
      count = 0;
      previous = undefined;
      return 3;
    }
  };
}
