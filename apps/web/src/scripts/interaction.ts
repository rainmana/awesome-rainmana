const theme=document.querySelector<HTMLButtonElement>('#theme-toggle');
if(theme){
  let saved:string|null=null;try{saved=localStorage.getItem('rainmana-theme');}catch{}
  const apply=(dark:boolean)=>{document.documentElement.dataset['theme']=dark?'dark':'light';theme.setAttribute('aria-label',dark?'Use light theme':'Use dark theme');};
  apply(saved==='dark'||(saved!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches));theme.hidden=false;
  theme.addEventListener('click',()=>{const dark=document.documentElement.dataset['theme']!=='dark';apply(dark);try{localStorage.setItem('rainmana-theme',dark?'dark':'light');}catch{}});
}
const search=document.querySelector<HTMLInputElement>('#search');let previous:HTMLElement|null=null;
if(search)document.addEventListener('keydown',event=>{
  const target=event.target as HTMLElement|null;
  if(event.key==='/'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!target?.closest('input,textarea,select,[contenteditable="true"]')){
    event.preventDefault();previous=document.activeElement instanceof HTMLElement?document.activeElement:null;search.focus();
  }else if(event.key==='Escape'&&document.activeElement===search){event.preventDefault();(previous??document.querySelector<HTMLElement>('.brand'))?.focus();}
});
