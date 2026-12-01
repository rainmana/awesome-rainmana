import { z } from 'zod';
import { hash } from '../../catalog/src/model.ts';

export const dimensions = ['domain', 'subdomain', 'capability', 'artifact', 'audience', 'platform', 'deployment', 'ecosystem', 'research'] as const;
export const dimensionSchema = z.enum(dimensions);
export type Dimension = z.infer<typeof dimensionSchema>;
export const categoryId = z.string().regex(/^(domain|subdomain|capability|artifact|audience|platform|deployment|ecosystem|research)\.[a-z][a-z0-9-]{0,79}$/);
export const versionSchema = z.string().regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/);
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const categorySchema = z.strictObject({
  id: categoryId, dimension: dimensionSchema, label: z.string().min(1).max(100),
  definition: z.string().min(12).max(1200), aliases: z.array(z.string().min(1).max(100)).max(20),
  parents: z.array(categoryId).max(5), status: z.enum(['active', 'deprecated']), replacedBy: z.array(categoryId).max(10),
});
export const ontologySchema = z.strictObject({
  schemaVersion: z.literal(1), version: versionSchema, status: z.enum(['draft', 'accepted']),
  categories: z.array(categorySchema).min(9).max(1000),
  relations: z.array(z.strictObject({ type: z.literal('related_to'), from: categoryId, to: categoryId })).max(2000),
});
export type Ontology = z.infer<typeof ontologySchema>;
export type Category = Ontology['categories'][number];
const unique = <T>(items: T[]) => new Set(items).size === items.length;

/** JSON Schema describes shape; this validator also enforces the graph and identifier contracts. */
export function validateOntology(value: unknown): Ontology {
  const ontology = ontologySchema.parse(value);
  const byId = new Map(ontology.categories.map(c => [c.id, c]));
  if (byId.size !== ontology.categories.length || dimensions.some(d => !ontology.categories.some(c => c.dimension === d && c.status === 'active'))) throw new Error('ONTOLOGY_IDENTITIES');
  for (const c of ontology.categories) {
    if (!c.id.startsWith(c.dimension + '.') || !unique(c.parents) || !unique(c.aliases) || !unique(c.replacedBy)) throw new Error('ONTOLOGY_IDENTITIES');
    if ((c.status === 'active' && c.replacedBy.length) || c.replacedBy.includes(c.id)) throw new Error('ONTOLOGY_REPLACEMENT');
    if (c.dimension === 'subdomain' && c.parents.length === 0) throw new Error('ONTOLOGY_PARENT');
    for (const id of c.parents) {
      const parent = byId.get(id);
      if (!parent || (c.status === 'active' && parent.status !== 'active')
        || !(parent.dimension === c.dimension || (c.dimension === 'subdomain' && parent.dimension === 'domain'))) throw new Error('ONTOLOGY_PARENT');
    }
    for (const id of c.replacedBy) {
      const target = byId.get(id);
      if (!target || target.status !== 'active' || target.dimension !== c.dimension) throw new Error('ONTOLOGY_REPLACEMENT');
    }
  }
  const visiting = new Set<string>(); const visited = new Set<string>();
  function visit(id: string): void {
    if (visiting.has(id)) throw new Error('ONTOLOGY_CYCLE');
    if (visited.has(id)) return;
    visiting.add(id); for (const parent of byId.get(id)!.parents) visit(parent);
    visiting.delete(id); visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  const relations = new Set<string>();
  for (const r of ontology.relations) {
    const key = [r.from, r.to].sort().join('|');
    if (!byId.has(r.from) || !byId.has(r.to) || r.from === r.to || relations.has(key)) throw new Error('ONTOLOGY_RELATION');
    relations.add(key);
  }
  return ontology;
}

export function ancestors(ontology: Ontology, id: string): Set<string> {
  const byId = new Map(ontology.categories.map(c => [c.id, c]));
  const result = new Set<string>(); const queue = [id];
  while (queue.length) {
    const next = queue.pop()!; const category = byId.get(next);
    if (!category) throw new Error('UNKNOWN_CATEGORY');
    if (result.has(next)) continue;
    result.add(next); queue.push(...category.parents);
  }
  return result;
}

/** An existing ID keeps its meaning forever, including across major releases. Retain deprecated tombstones. */
export function validateEvolution(beforeValue: unknown, afterValue: unknown): void {
  const before = validateOntology(beforeValue); const after = validateOntology(afterValue);
  const a = before.version.split('.').map(Number); const b = after.version.split('.').map(Number);
  const order = b[0]! - a[0]! || b[1]! - a[1]! || b[2]! - a[2]!;
  if (order <= 0) throw new Error('ONTOLOGY_VERSION_NOT_INCREASED');
  const next = new Map(after.categories.map(c => [c.id, c]));
  let structural = before.categories.length !== after.categories.length || JSON.stringify(before.relations) !== JSON.stringify(after.relations);
  for (const old of before.categories) {
    const current = next.get(old.id);
    if (!current || current.dimension !== old.dimension || current.definition !== old.definition) throw new Error('ONTOLOGY_MEANING_CHANGED');
    if (old.status === 'deprecated' && current.status !== 'deprecated') throw new Error('ONTOLOGY_ID_REVIVED');
    structural ||= JSON.stringify([old.parents, old.status, old.replacedBy]) !== JSON.stringify([current.parents, current.status, current.replacedBy]);
  }
  if (structural && a[0] === b[0] && a[1] === b[1]) throw new Error('ONTOLOGY_MINOR_VERSION_REQUIRED');
}

export async function ontologyHash(ontology: Ontology): Promise<string> { return hash(validateOntology(ontology)); }

export function activeCategory(ontology: Ontology, id: string): Category {
  const category = ontology.categories.find(c => c.id === id);
  if (!category || category.status !== 'active') throw new Error('UNKNOWN_OR_DEPRECATED_CATEGORY');
  return category;
}

export function migrateCategoryIds(before: Ontology, after: Ontology, ids: string[]): string[] {
  validateEvolution(before, after);
  const mapped = ids.map(id => {
    if (!before.categories.some(c => c.id === id)) throw new Error('UNKNOWN_CATEGORY');
    const current = after.categories.find(c => c.id === id)!;
    if (current.status === 'active') return id;
    if (current.replacedBy.length !== 1) throw new Error('HUMAN_MIGRATION_DECISION_REQUIRED');
    return current.replacedBy[0]!;
  });
  return [...new Set(mapped)].sort();
}
