import { z } from 'zod';
import { fromGitHub, hash, starRecordSchema } from '../../catalog/src/model.ts';
import { evidenceInputHash, makeEvidence, validEvidencePath, validateEvidence } from '../../classification/src/contracts.ts';
import type { Evidence } from '../../classification/src/contracts.ts';
import { API_VERSION } from './github.ts';

export type EvidenceFailure = 'NOT_PUBLIC' | 'IDENTITY_MISMATCH' | 'SOURCE_DRIFT' | 'HTTP_ERROR' | 'RATE_LIMITED' | 'TRANSPORT_ERROR' | 'TIMEOUT'
  | 'BODY_LIMIT' | 'INVALID_RESPONSE' | 'INVALID_README' | 'BLOB_MISMATCH' | 'INVALID_EVIDENCE';
export class EvidenceFault extends Error {
  readonly code: EvidenceFailure; readonly retryAt: string | null;
  constructor(code: EvidenceFailure, retryAt: string | null = null) { super(code); this.code = code; this.retryAt = retryAt; }
}
export type ReadmeReceipt = { repositoryId: number; observedAt: string; status: 'captured' | 'missing'; commitSha: string;
  path: string | null; blobSha: string | null; fileBytes: number; excerptBytes: number; truncated: boolean; requests: number };
export type ReadmeOutcome = { ok: true; evidence: Evidence; receipt: ReadmeReceipt } | { ok: false; code: EvidenceFailure; retryAt: string | null; requests: number };
export interface ReadmeOptions {
  fetch?: typeof fetch; token?: string; now?: () => Date; sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number; maxRunMs?: number; maxFileBytes?: number; excerptBytes?: number;
  onRestriction?: (id: number, observedAt: string) => Promise<void>;
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const gitSha = z.string().regex(/^[a-f0-9]{40}$/);
const fileSchema = z.object({ type: z.literal('file'), path: z.string().min(1).max(1024), sha: gitSha,
  size: z.number().int().nonnegative().max(262144), encoding: z.literal('base64'), content: z.string().max(400000) });
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`); const input = new Uint8Array(header.length + bytes.length);
  input.set(header); input.set(bytes, header.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', input))].map(n => n.toString(16).padStart(2, '0')).join('');
}

/** Fixed API hosts only. No README links, images, HTML, scripts or download URLs are followed or executed. */
export async function captureReadme(value: unknown, options: ReadmeOptions = {}): Promise<ReadmeOutcome> {
  let requests = 0;
  try {
    const prior = starRecordSchema.parse(value); const id = prior.repository.id;
    const now = options.now ?? (() => new Date()); const transport = options.fetch ?? fetch;
    const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const timeout = options.timeoutMs ?? 15000; const maxRun = options.maxRunMs ?? 60000;
    const maxFile = options.maxFileBytes ?? 262144; const excerptLimit = options.excerptBytes ?? 8192;
    if (![timeout, maxRun, maxFile, excerptLimit].every(n => Number.isSafeInteger(n) && n > 0)
      || timeout > 15000 || maxRun > 60000 || maxFile > 262144 || excerptLimit > 8192) throw new EvidenceFault('INVALID_RESPONSE');
    const deadline = performance.now() + maxRun;
    async function get(path: string): Promise<{ status: number; body: unknown }> {
      const url = new URL(path, 'https://api.github.com');
      if (url.origin !== 'https://api.github.com' || url.username || url.password || url.hash) throw new EvidenceFault('INVALID_RESPONSE');
      for (let attempt = 0; attempt < 3; attempt++) {
        const remaining = Math.floor(deadline - performance.now()); if (remaining < 1) throw new EvidenceFault('TIMEOUT');
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
        const operation = async () => {
          requests++;
          const response = await transport(url.href, { redirect: 'manual', signal: controller.signal, headers: {
            Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': 'Awesome-Rainmana-evidence',
            ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          } });
          if (response.status !== 200) {
            await response.body?.cancel();
            if (response.status === 429 || (response.status === 403 && (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'))) {
              const retry = response.headers.get('retry-after'); const reset = Number(response.headers.get('x-ratelimit-reset'));
              const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now().getTime() : reset > 0 ? reset * 1000 - now().getTime() : 60000;
              throw new EvidenceFault('RATE_LIMITED', new Date(now().getTime() + (Number.isFinite(delay) ? Math.min(Math.max(delay, 0), 86400000) : 60000)).toISOString());
            }
            return { status: response.status, body: null };
          }
          const reader = response.body?.getReader(); if (!reader) throw new EvidenceFault('INVALID_RESPONSE');
          let size = 0; const chunks: Uint8Array[] = [];
          try {
            for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
              if (size > 2097152) throw new EvidenceFault('BODY_LIMIT'); chunks.push(next.value); }
          } finally { await reader.cancel().catch(() => {}); }
          const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          try { return { status: 200, body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown }; }
          catch { throw new EvidenceFault('INVALID_RESPONSE'); }
        };
        try {
          const result = await Promise.race([operation(), new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new EvidenceFault('TIMEOUT')); }, Math.min(timeout, remaining)); })]);
          if (timer) clearTimeout(timer);
          if (result.status >= 500 && result.status < 600 && attempt < 2) { await sleep(250 * 2 ** attempt); continue; }
          return result;
        } catch (error) {
          if (timer) clearTimeout(timer);
          const fault = error instanceof EvidenceFault ? error : new EvidenceFault('TRANSPORT_ERROR');
          if (['TRANSPORT_ERROR', 'TIMEOUT'].includes(fault.code) && attempt < 2) { await sleep(250 * 2 ** attempt); continue; }
          throw fault;
        }
      }
      throw new EvidenceFault('TRANSPORT_ERROR');
    }
    async function publicRepository() {
      const result = await get(`/repositories/${id}`);
      if (result.status !== 200) throw new EvidenceFault('HTTP_ERROR');
      const raw = result.body;
      if (!object(raw) || raw.id !== id || raw.node_id !== prior.repository.nodeId) throw new EvidenceFault('IDENTITY_MISMATCH');
      if (!(raw.private === false && raw.visibility === 'public')) { await options.onRestriction?.(id, now().toISOString()); throw new EvidenceFault('NOT_PUBLIC'); }
      return fromGitHub(raw, now().toISOString());
    }
    const before = await publicRepository();
    if (!before.defaultBranch) throw new EvidenceFault('INVALID_RESPONSE');
    const path = `/repos/${before.fullName.split('/').map(encodeURIComponent).join('/')}`;
    const commits = await get(`${path}/commits?sha=${encodeURIComponent(before.defaultBranch)}&per_page=1`);
    if (commits.status !== 200) throw new EvidenceFault('HTTP_ERROR');
    const commitSha = z.array(z.object({ sha: gitSha })).length(1).parse(commits.body)[0]!.sha;
    const readme = await get(`${path}/readme?ref=${commitSha}`);
    if (![200, 404].includes(readme.status)) throw new EvidenceFault('HTTP_ERROR');
    // Revoke before parsing or persisting content if visibility changed during the fetch.
    const after = await publicRepository();
    if (after.fullName !== before.fullName || after.defaultBranch !== before.defaultBranch) throw new EvidenceFault('SOURCE_DRIFT');
    const evidence = await makeEvidence({ repository: after, starredAt: prior.starredAt });
    const receipt: ReadmeReceipt = { repositoryId: id, observedAt: after.observedAt, status: readme.status === 404 ? 'missing' : 'captured', commitSha,
      path: null, blobSha: null, fileBytes: 0, excerptBytes: 0, truncated: false, requests };
    if (readme.status === 404) return { ok: true, evidence, receipt };
    const file = fileSchema.safeParse(readme.body);
    if (!file.success || !validEvidencePath(file.data.path) || file.data.size > maxFile) throw new EvidenceFault('INVALID_README');
    const compact = file.data.content.replace(/[\r\n\t ]/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) throw new EvidenceFault('INVALID_README');
    const decoded = atob(compact); if (btoa(decoded) !== compact) throw new EvidenceFault('INVALID_README');
    const bytes = Uint8Array.from(decoded, c => c.charCodeAt(0));
    if (bytes.length !== file.data.size || await gitBlobSha(bytes) !== file.data.sha) throw new EvidenceFault('BLOB_MISMATCH');
    // Preserve a UTF-8 BOM in the selected text so recorded byte ranges remain exact.
    let whole: string; try { whole = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new EvidenceFault('INVALID_README'); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(whole) || !whole.trim()) throw new EvidenceFault('INVALID_README');
    let end = Math.min(bytes.length, excerptLimit); let text = '';
    while (end > 0) { try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.slice(0, end)); break; } catch { end--; } }
    if (!text.trim()) throw new EvidenceFault('INVALID_README');
    evidence.excerpts.push({ id: 'readme-introduction', kind: 'readme', url: `${after.url}/blob/${commitSha}/${file.data.path.split('/').map(encodeURIComponent).join('/')}`,
      text, contentHash: await hash(text), blobSha: file.data.sha, commitSha, path: file.data.path, startByte: 0, endByte: end });
    evidence.inputHash = await evidenceInputHash(evidence.repository, evidence.excerpts);
    return { ok: true, evidence: await validateEvidence(evidence), receipt: { ...receipt, path: file.data.path, blobSha: file.data.sha, fileBytes: bytes.length, excerptBytes: end, truncated: end < bytes.length } };
  } catch (error) {
    const fault = error instanceof EvidenceFault ? error : new EvidenceFault('INVALID_EVIDENCE');
    return { ok: false, code: fault.code, retryAt: fault.retryAt, requests };
  }
}
