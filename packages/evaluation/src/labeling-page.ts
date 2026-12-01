import { createHash } from 'node:crypto';
import { validatePacket } from './packet.ts';
import type { Packet } from './packet.ts';
import { dimensions, validateOntology } from '../../ontology/src/ontology.ts';
import type { Ontology } from '../../ontology/src/ontology.ts';

/** Standalone local review aid. No authentication, networking, persistent storage or publication. */
export async function labelingPage(packetValue: Packet, ontologyValue: Ontology): Promise<string> {
  const ontology = validateOntology(ontologyValue); const packet = await validatePacket(packetValue, ontology);
  if (packet.items.some(i => i.evidence.excerpts.length !== 1 || i.evidence.excerpts[0]?.id !== 'metadata' || i.evidence.excerpts[0]?.kind !== 'upstream_metadata')) throw new Error('LABELER_REQUIRES_METADATA_PACKET');
  const data = JSON.stringify({ packet, ontology, dimensions }).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const style = `:root{font-family:system-ui,sans-serif;color:#172b35;background:#f5f4ef}body{max-width:1200px;margin:0 auto;padding:24px}h1{font-size:30px;margin-bottom:6px}p{line-height:1.5}header{border-bottom:2px solid #274d54;padding-bottom:20px}button,input,select{font:inherit;padding:9px;border:1px solid #8c9b9e;border-radius:4px}button{cursor:pointer;background:#fff}button.primary{background:#244d54;color:white}nav{display:flex;gap:10px;flex-wrap:wrap;margin:20px 0}main{display:grid;grid-template-columns:1fr 1fr;gap:24px}section,fieldset{background:white;border:1px solid #ccd3ce;padding:16px;border-radius:6px;margin-bottom:14px}fieldset label{display:block;margin:10px 0}legend{font-weight:650}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 ui-monospace,monospace}.hint{font-size:14px;color:#425961}.error{color:#9e2525}#message{min-height:24px;font-weight:600}a{color:#175f73}#repo{max-width:100%}input[type=checkbox]{margin-right:8px}footer{margin:20px 0}.controls{display:flex;gap:12px;align-items:center;flex-wrap:wrap}@media(max-width:800px){main{grid-template-columns:1fr}body{padding:14px}}`;
  const script = 'const data=' + data + ';\n' + String.raw`
const byId = id => document.getElementById(id);
const {packet,ontology,dimensions} = data;
const annotations = new Map();
let current = null;
const message = (text,error=false) => {byId('message').textContent=text;byId('message').className=error?'error':'';};
const reviewer = () => byId('reviewer').value.trim();
const key = (id,person) => id+':'+person;
function chooseList(){
  const split=byId('heldout').checked?'held_out':'development';
  const select=byId('repo'); select.replaceChildren();
  for(const item of packet.items.filter(i=>i.split===split)){
    const option=document.createElement('option'); option.value=String(item.repositoryId);
    option.textContent=item.evidence.repository.repository.fullName+(item.secondReviewRequired?' · second review required':''); select.append(option);
  }
  render();
}
function render(){
  current=packet.items.find(i=>i.repositoryId===Number(byId('repo').value));
  if(!current)return;
  const repo=current.evidence.repository.repository;
  byId('name').textContent=repo.fullName; byId('upstream').href=repo.url;
  byId('evidence').textContent=current.evidence.excerpts.map(e=>'Evidence ID: '+e.id+'\n'+e.text).join('\n\n');
  byId('details').textContent='Stable ID '+current.repositoryId+' · Source observed '+repo.observedAt+' · '+current.split;
  const saved=annotations.get(key(current.repositoryId,reviewer()));
  const form=byId('judgments'); form.replaceChildren();
  for(const dimension of dimensions){
    const field=document.createElement('fieldset');field.dataset.dimension=dimension;
    const legend=document.createElement('legend');legend.textContent=dimension;field.append(legend);
    const state=document.createElement('select');state.setAttribute('aria-label',dimension+' evidence status');
    for(const [value,label] of [['','Choose a judgment'],['unknown','Unknown — insufficient evidence'],['labeled','Reviewed — choose supported categories below']]){
      const option=document.createElement('option');option.value=value;option.textContent=label;state.append(option);
    }
    field.append(state);const choices=document.createElement('div');field.append(choices);
    const old=saved?.judgments.find(j=>j.dimension===dimension);state.value=old?.status??'';
    for(const category of ontology.categories.filter(c=>c.dimension===dimension&&c.status==='active')){
      const label=document.createElement('label');const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.value=category.id;
      checkbox.checked=old?.categoryIds.includes(category.id)??false;label.append(checkbox,document.createTextNode(category.label+' — '+category.definition));choices.append(label);
    }
    const update=()=>{choices.hidden=state.value!=='labeled';if(state.value!=='labeled')for(const c of choices.querySelectorAll('input'))c.checked=false;};
    state.addEventListener('change',update);update();form.append(field);
  }
  byId('attest').checked=false;
  byId('progress').textContent=annotations.size+' saved annotations in memory. Download before closing. Other reviewers’ judgments are not displayed.';
}
byId('save').addEventListener('click',()=>{
  if(!/^[a-zA-Z0-9_-]{1,60}$/.test(reviewer()))return message('Enter a pseudonymous reviewer ID (letters, numbers, _ or -).',true);
  if(!byId('attest').checked)return message('Confirm that you personally reviewed the evidence.',true);
  const judgments=[];
  for(const field of byId('judgments').querySelectorAll('fieldset')){
    const status=field.querySelector('select').value;
    if(!status)return message('Choose reviewed or unknown for every dimension.',true);
    const categoryIds=[...field.querySelectorAll('input:checked')].map(input=>input.value);
    judgments.push({dimension:field.dataset.dimension,status,categoryIds:status==='labeled'?categoryIds:[],evidenceIds:status==='labeled'?['metadata']:[]});
  }
  annotations.set(key(current.repositoryId,reviewer()),{repositoryId:current.repositoryId,annotator:reviewer(),origin:'human',humanAttested:true,reviewedAt:new Date().toISOString(),judgments});
  render();message('Saved this annotation in memory. Download your work to keep it.');
});
byId('download').addEventListener('click',()=>{
  const payload={schemaVersion:1,datasetId:packet.datasetId,ontologyHash:packet.ontologyHash,annotations:[...annotations.values()],adjudications:[]};
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='rainmana-human-labels.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
byId('import').addEventListener('change',async event=>{
  try{
    const file=event.target.files[0];if(!file)return;if(file.size>2000000)throw new Error('File is too large.');
    const input=JSON.parse(await file.text());
    if(input.schemaVersion!==1||input.datasetId!==packet.datasetId||input.ontologyHash!==packet.ontologyHash||!Array.isArray(input.annotations)||!Array.isArray(input.adjudications)||input.adjudications.length)throw new Error('Use an unadjudicated labels file from this packet.');
    const clean=[];const seen=new Set();
    for(const a of input.annotations){
      if(!packet.items.some(i=>i.repositoryId===a.repositoryId)||typeof a.annotator!=='string'||!/^[a-zA-Z0-9_-]{1,60}$/.test(a.annotator)||a.origin!=='human'||a.humanAttested!==true||typeof a.reviewedAt!=='string'||!Number.isFinite(Date.parse(a.reviewedAt))||!Array.isArray(a.judgments)||a.judgments.length!==9)throw new Error('Invalid annotation.');
      const k=key(a.repositoryId,a.annotator);if(seen.has(k))throw new Error('Duplicate reviewer annotation.');seen.add(k);
      const ds=new Set();const judgments=[];
      for(const j of a.judgments){
        if(!dimensions.includes(j.dimension)||ds.has(j.dimension)||!['unknown','labeled'].includes(j.status)||!Array.isArray(j.categoryIds)||!Array.isArray(j.evidenceIds)||new Set(j.categoryIds).size!==j.categoryIds.length||new Set(j.evidenceIds).size!==j.evidenceIds.length||j.categoryIds.some(id=>!ontology.categories.some(c=>c.id===id&&c.dimension===j.dimension&&c.status==='active'))||j.evidenceIds.some(id=>id!=='metadata')||(j.status==='unknown'&&(j.categoryIds.length||j.evidenceIds.length))||(j.status==='labeled'&&j.evidenceIds.length!==1))throw new Error('Invalid dimension judgment.');
        ds.add(j.dimension);judgments.push({dimension:j.dimension,status:j.status,categoryIds:j.categoryIds,evidenceIds:j.evidenceIds});
      }
      clean.push({repositoryId:a.repositoryId,annotator:a.annotator,origin:'human',humanAttested:true,reviewedAt:a.reviewedAt,judgments});
    }
    for(const a of clean)annotations.set(key(a.repositoryId,a.annotator),a);render();message('Imported annotations. CLI validation remains required.');
  }catch(error){message('Import rejected: '+error.message,true);}
});
byId('heldout').addEventListener('change',()=>{
  if(byId('heldout').checked&&!confirm('Held-out examples must not be used for tuning. Has the evaluation configuration been frozen?'))byId('heldout').checked=false;
  chooseList();
});
byId('repo').addEventListener('change',render);byId('reviewer').addEventListener('change',render);
byId('dataset').textContent='Packet '+packet.datasetId.slice(0,12)+' · ontology '+packet.ontologyVersion+' · 150 examples';chooseList();
`;
  const digest = (value: string) => createHash('sha256').update(value).digest('base64');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest(script)}'; style-src 'sha256-${digest(style)}'; base-uri 'none'; form-action 'none'"><title>Rainmana — human classification review</title><style>${style}</style></head><body>
<header><p class="hint">AWESOME RAINMANA / ONTOLOGY LAB</p><h1>Human classification review</h1><p id="dataset"></p><p>Review the source evidence, then assign only supported categories. Choose <strong>unknown</strong> when metadata is insufficient. This page works locally and sends nothing to a server. A category is not an endorsement.</p></header>
<nav><label>Reviewer ID <input id="reviewer" autocomplete="off" placeholder="Your pseudonym"></label><label><input id="heldout" type="checkbox">Reveal held-out set</label><button id="download">Download labels</button><label>Import saved labels <input id="import" type="file" accept="application/json"></label></nav>
<label>Repository <select id="repo"></select></label><p id="progress" class="hint"></p><p id="message" role="status" aria-live="polite"></p>
<main><div><section><h2 id="name"></h2><p id="details" class="hint"></p><a id="upstream" target="_blank" rel="noopener noreferrer">Open upstream repository</a><pre id="evidence"></pre></section><section><h2>Evidence rules</h2><p>Source language does not establish supported platforms or integration ecosystems. A missing claim is not evidence of absence. Use “reviewed” with no categories only when the supplied evidence supports that negative judgment.</p><p>This first packet pins metadata only. Use upstream pages to identify missing evidence, but mark that dimension unknown until a reviewed packet revision contains the additional evidence. Do not paste private notes or secrets.</p></section></div>
<div><div id="judgments"></div><footer><p><label><input id="attest" type="checkbox">I personally reviewed this evidence and these judgments.</label></p><button class="primary" id="save">Save reviewed annotation</button></footer></div></main><script>${script}</script></body></html>\n`;
}
