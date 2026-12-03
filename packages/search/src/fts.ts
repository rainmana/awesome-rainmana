import { sha256 } from '../../ontology/src/ontology.ts';

/** SQL identifiers are derived only from a validated content hash, never query text. */
export function ftsTable(snapshotId:string):string { return `catalog_fts_${sha256.parse(snapshotId)}`; }
