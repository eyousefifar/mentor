import { encode } from "gpt-tokenizer";

/**
 * Token counting for budgets and the chunk policy (docs/02: pure-JS BPE,
 * for budget arithmetic, not billing exactness).
 */
export function countTokens(text: string): number {
  return encode(text).length;
}
