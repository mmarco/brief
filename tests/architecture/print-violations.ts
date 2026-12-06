// Dev aid: prints today's violations as allowlist lines. `npx tsx tests/architecture/print-violations.ts`
import { productionImportEdges } from './importGraph';
import { edgeKey, RULES } from './rules';
const seen = new Set<string>();
for (const e of productionImportEdges())
  for (const r of RULES)
    if (r.violates(e)) {
      const line = `${r.id}\t${edgeKey(e)}`;
      if (!seen.has(line)) {
        seen.add(line);
        console.log(line);
      }
    }
