import { describe, expect, it } from 'vitest';
import { activeCategory, ancestors, migrateCategoryIds, ontologyHash, validateEvolution, validateOntology } from '../packages/ontology/src/ontology.ts';
import { effectiveLabels } from '../packages/classification/src/contracts.ts';

import { ontology } from './classification-fixtures.ts';
const changed = () => structuredClone(ontology);

describe('versioned ontology', () => {
  it('covers every dimension with unique stable identifiers and validated ancestry', () => {
    expect(new Set(ontology.categories.map(c => c.dimension)).size).toBe(9);
    expect(ontology.categories.length).toBeGreaterThan(100);
    expect([...ancestors(ontology, 'subdomain.application-security')]).toEqual(['subdomain.application-security', 'domain.security']);
  });
  it('allows a display rename without changing the category identity or meaning', async () => {
    const next = changed(); next.version = '0.1.1'; next.categories[0]!.label = 'Machine intelligence';
    expect(() => validateEvolution(ontology, next)).not.toThrow();
    expect(next.categories[0]!.id).toBe(ontology.categories[0]!.id);
    expect(await ontologyHash(next)).not.toBe(await ontologyHash(ontology));
  });
  it('rejects missing identities and changed meanings even across major versions', () => {
    const next = changed(); next.version = '2.0.0'; next.categories[0]!.definition = 'A silently different meaning.';
    expect(() => validateEvolution(ontology, next)).toThrow('ONTOLOGY_MEANING_CHANGED');
    const removed = changed(); removed.version = '2.0.0'; removed.categories = removed.categories.filter(c => c.id !== 'capability.embedding');
    expect(() => validateEvolution(ontology, removed)).toThrow('ONTOLOGY_MEANING_CHANGED');
  });
  it('rejects cycles, invalid parents, duplicate IDs and unknown relations', () => {
    const cycle = changed(); cycle.categories.find(c => c.id === 'domain.ai')!.parents = ['domain.ai'];
    expect(() => validateOntology(cycle)).toThrow('ONTOLOGY_CYCLE');
    const parent = changed(); parent.categories.find(c => c.id === 'subdomain.language-models')!.parents = ['platform.linux'];
    expect(() => validateOntology(parent)).toThrow('ONTOLOGY_PARENT');
    const duplicate = changed(); duplicate.categories.push(duplicate.categories[0]!);
    expect(() => validateOntology(duplicate)).toThrow('ONTOLOGY_IDENTITIES');
    const related = changed(); related.relations[0]!.to = 'research.invented';
    expect(() => validateOntology(related)).toThrow('ONTOLOGY_RELATION');
  });
  it('requires a minor version for structure changes and keeps ambiguous manual migrations blocked', () => {
    const next = changed(); next.version = '0.1.1';
    const item = next.categories.find(c => c.id === 'capability.embedding')!; item.status = 'deprecated'; item.replacedBy = ['capability.classification', 'capability.information-retrieval'];
    expect(() => validateEvolution(ontology, next)).toThrow('ONTOLOGY_MINOR_VERSION_REQUIRED');
    next.version = '0.2.0'; expect(() => validateEvolution(ontology, next)).not.toThrow();
    expect(() => migrateCategoryIds(ontology, next, ['capability.embedding'])).toThrow('HUMAN_MIGRATION_DECISION_REQUIRED');
    item.replacedBy = ['capability.information-retrieval'];
    expect(migrateCategoryIds(ontology, next, ['capability.embedding'])).toEqual(['capability.information-retrieval']);
    expect(() => activeCategory(next, 'capability.embedding')).toThrow('UNKNOWN_OR_DEPRECATED_CATEGORY');
  });
  it('keeps explicit human exclusions dominant over machine labels, includes and ancestor expansion', () => {
    expect(effectiveLabels(ontology, ['subdomain.application-security', 'capability.static-analysis'], { includes: ['artifact.cli', 'subdomain.application-security'], excludes: ['domain.security', 'capability.static-analysis'] })).toEqual(['artifact.cli']);
    expect(effectiveLabels(ontology, ['subdomain.application-security'], { includes: [], excludes: [] })).toEqual(['domain.security', 'subdomain.application-security']);
  });
});
