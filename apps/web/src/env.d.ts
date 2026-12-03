import type { CatalogContext, CatalogReader } from '../../../packages/search/src/reader.ts';
declare global {
  namespace App { interface Locals { catalog:CatalogReader; catalogContext:CatalogContext|null; guard:CatalogContext|null; } }
}
export {};
