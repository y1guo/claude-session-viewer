/** Sum estimated costs, staying null only when nothing was priced: unpriced is not free. */
export function sumCost(costs: (number | null)[]): number | null {
  return costs.reduce<number | null>((sum, c) => (c === null ? sum : (sum ?? 0) + c), null);
}
