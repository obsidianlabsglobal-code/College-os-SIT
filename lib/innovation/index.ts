import type { Experiment } from "./types";
import { graphExperiments } from "./graphs";
import { learningExperiments } from "./learning";
import { operationsExperiments } from "./operations";
import { passportExperiments } from "./passport";

// Every invention experiment, sorted by registry ID.
export const experiments: Experiment[] = [graphExperiments, learningExperiments, operationsExperiments, passportExperiments].flat()
  .sort((a, b) => a.id.localeCompare(b.id));
const seen = new Set<string>();
for (const item of experiments) {
  if (seen.has(item.id) || seen.has(item.key)) throw new Error(`Duplicate invention experiment ${item.id}/${item.key}`);
  seen.add(item.id); seen.add(item.key);
}
