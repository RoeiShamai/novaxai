// יכולת שלא פורטה מסומנת במקף. השיחות מופרדות לפי חשבון.
'use strict';
const $=(s,root=document)=>root.querySelector(s), $$=(s,root=document)=>Array.from(root.querySelectorAll(s));
const page=document.body.id, root=document.documentElement;
const paths={
 menu:'M3 6h18M3 12h18M3 18h18',close:'M6 6l12 12M6 18L18 6',plus:'M12 4v16M4 12h16',
 sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
 moon:'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z',arrow:'M21 12H3m7-7-7 7 7 7',
 person:'M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 21v-2a6 5 0 0 1 6-5h4a6 5 0 0 1 6 5v2M20 6v6m-3-3h6',
 talk:'M21 14a4 4 0 0 1-4 4H9l-6 4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4ZM7 9h10M7 13h6',
 history:'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l4 2',
 lock:'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
 eye:'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 clip:'M20 11l-9 9a6 6 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9',
 world:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
 mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4',
 send:'M12 21V4M5 11l7-7 7 7',stop:'M7 7h10v10H7Z',copy:'M9 9h11v11H9ZM5 15V4h11',up:'M12 19V5m-6 6 6-6 6 6',down:'M12 5v14m6-6-6 6-6-6',speaker:'M4 10v4h4l6 5V5L8 10ZM17 9a5 5 0 0 1 0 6',share:'M12 3v12m-5-5 5-5 5 5M5 15v5h14v-5',gift:'M4 11h16v9H4ZM2 7h20v4H2ZM12 7v13M12 7C9.2 7 7.5 6.1 7.5 4.6 7.5 3.2 8.9 2.6 10 3.4 11.1 4.2 12 7 12 7Zm0 0c2.8 0 4.5-.9 4.5-2.4 0-1.4-1.4-2-2.5-1.2C12.9 4.2 12 7 12 7Z'
};
function icon(key){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[key]+'"/></svg>'}
$$('[data-icon]').forEach(e=>e.insertAdjacentHTML('afterbegin',icon(e.dataset.icon)));
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const ltr=v=>'<bdi dir="ltr">'+esc(v)+'</bdi>';
const num=v=>Number.isFinite(v)?new Intl.NumberFormat('he-IL').format(v):'—';
const date=v=>v&&Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('he-IL',{dateStyle:'medium'}).format(new Date(v)):'—';
const storage=v=>({postgres:'מסד נתונים',memory:'זיכרון זמני'})[v]||'—';
function pref(k,v){try{if(v===undefined)return localStorage.getItem('novax.'+k);localStorage.setItem('novax.'+k,v)}catch{}}
let timeout;
function toast(message){const t=$('#toast');t.textContent=message;t.hidden=false;clearTimeout(timeout);timeout=setTimeout(()=>t.hidden=true,5000)}
class ApiError extends Error{
 constructor(status,data){super(data.message||'לא ניתן להשלים את הבקשה כרגע.');Object.assign(this,data,{status})}
}
async function api(url,body,consume,controller=new AbortController()){
 // A streamed answer is not a request that should be cut at 30 seconds: code
 // answers legitimately take minutes. Only plain requests keep the short timer.
 const timer=setTimeout(()=>controller.abort(),consume?600000:30000);
 try{
  const response=await fetch(url,{credentials:'same-origin',signal:controller.signal,headers:{'Content-Type':'application/json',Accept:consume?'text/event-stream':'application/json'},method:body===undefined?'GET':'POST',body:body==null?undefined:JSON.stringify(body)});
  if(response.ok&&consume)return await consume(response.body.getReader());
  const data=response.status===204?{}:await response.json().catch(()=>{if(response.ok&&url!=='/api/auth/logout')throw new ApiError(response.status,{});return {}});
  if(!response.ok){
   if(response.status===401&&page!=='auth')location.replace(url==='/api/checkout'?'/login?next=/plans':'/login');
   if(response.status===403&&page==='admin')location.replace('/admin-denied.html');
   throw new ApiError(response.status,data)
  }
  if(url==='/api/me'&&!data.user&&['app','admin','account'].includes(page)){location.replace('/login');throw new ApiError(401,{})}
  return data
 }catch(e){if(e instanceof ApiError)throw e;throw new ApiError(0,{error:'network',message:controller.signal.aborted?'הבקשה נעצרה.':'החיבור נכשל. נסו שוב.'})}
 finally{clearTimeout(timer)}
}

// One dialog for the whole site: the browser's own confirm() looks foreign next
// to the rest of the design, cannot be themed, and on a phone it is a thin strip
// at the top of the screen.
function askConfirm(opts){
 const o=opts||{};
 return new Promise(resolve=>{
  const veil=document.createElement('div');veil.className='nx-confirm-veil';
  const box=document.createElement('div');box.className='nx-confirm';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.tabIndex=-1;
  const h=document.createElement('h3');h.textContent=o.title||'לאשר?';
  const p=document.createElement('p');p.textContent=o.body||'';
  const row=document.createElement('div');row.className='nx-confirm-row';
  const cancel=document.createElement('button');cancel.type='button';cancel.className='nx-confirm-cancel';cancel.textContent=o.cancelLabel||'ביטול';
  const ok=document.createElement('button');ok.type='button';ok.className='nx-confirm-ok'+(o.danger===false?'':' danger');ok.textContent=o.confirmLabel||'אישור';
  row.append(cancel,ok);
  if(o.body)p;box.append(h);
  if(o.body)box.append(p);
  box.append(row);veil.append(box);document.body.append(veil);
  const back=document.activeElement;
  function close(result){
   document.removeEventListener('keydown',onKey,true);
   veil.remove();
   try{if(back&&back.focus)back.focus()}catch(e){}
   resolve(result);
  }
  function onKey(e){
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(false)}
   else if(e.key==='Tab'){e.preventDefault();const to=document.activeElement===ok?cancel:ok;to.focus()}
  }
  veil.onclick=e=>{if(e.target===veil)close(false)};
  cancel.onclick=()=>close(false);
  ok.onclick=()=>close(true);
  document.addEventListener('keydown',onKey,true);
  requestAnimationFrame(()=>{veil.classList.add('in');box.focus()});
 });
}

function retry(el,e,fn){el.innerHTML=esc(e.message)+' <button data-retry>ניסיון נוסף</button>';$('button',el).onclick=fn}
function session(user){
 $$('.login').forEach(el=>el.hidden=!!user);
 $$('.logout').forEach(el=>el.hidden=!user);
 $$('[data-start]').forEach(el=>{
  if(user){el.href='/app';el.textContent='לשיחה'}
  if(el.classList.contains('big')&&!$('svg',el))el.insertAdjacentHTML('beforeend',icon('arrow'))
 })
}
session(null);
$$('.logout').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/api/auth/logout',null);location.replace('/')}catch(e){toast(e.message);b.disabled=false}});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
$$('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
if($('.mobile'))$('.mobile').onclick=()=>$('#navigation').showModal();
if($('#navigation'))$('#navigation').onclick=e=>{if(e.target.closest('a')||e.target===e.currentTarget)e.currentTarget.close()};
function themeIcon(){if($('.theme'))$('.theme').innerHTML=icon(root.dataset.theme==='light'?'moon':'sun')}
themeIcon();
if($('.theme'))$('.theme').onclick=()=>{root.dataset.theme=root.dataset.theme==='light'?'dark':'light';pref('theme',root.dataset.theme);themeIcon();if(page==='index')sky()};
function sky(){
 const c=$('canvas'),ctx=c.getContext('2d'),d=Math.min(devicePixelRatio,2),w=c.width=c.offsetWidth*d,h=c.height=c.offsetHeight*d;
 const light=root.dataset.theme==='light',tone=a=>'rgba('+(light?'0,0,0,':'255,255,255,')+a+')';
 let seed=41;const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 for(let i=0;i<w*h/(470*d*d);i++){
  const x=rand()*w,y=rand()*h,r=(.2+rand()**4*1.1)*d;
  ctx.fillStyle=tone((.16+rand()*.7)*(Math.abs(x/w-.5)<.26?.26:1));
  ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  if(i%95===0){ctx.fillRect(x-4*d,y,8*d,d*.65);ctx.fillRect(x,y-4*d,d*.65,8*d)}
 }
 const radius=w*w/(8*h*.2)+h*.1,cy=h*.76+radius;
 const g=ctx.createRadialGradient(w/2,cy,radius-h*.24,w/2,cy,radius+h*.42);
 for(const [stop,a] of [[0,0],[.19,.01],[.30,.055],[.35,.17],[.361,.59],[.364,1],[.367,.69],[.38,.38],[.42,.17],[.54,.055],[.75,.012],[1,0]])g.addColorStop(stop,tone(a*(light?.45:1)));
 ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
 ctx.globalCompositeOperation='destination-out';
 const fade=ctx.createLinearGradient(0,h*.66,0,h);fade.addColorStop(0,'transparent');fade.addColorStop(.34,'#0001');fade.addColorStop(1,'black');ctx.fillStyle=fade;ctx.fillRect(0,0,w,h);ctx.globalCompositeOperation='source-over'
}
if(page==='index'){sky();new ResizeObserver(sky).observe($('.hero'))}
let googleStarted=false;
async function onGoogleCredential(response){
 const error=$('[role=alert]');
 if(!response||!response.credential){if(error)error.textContent='ההתחברות עם Google לא הושלמה.';return}
 if(error)error.textContent='';
 try{
  await api('/api/auth/google',{credential:response.credential});
  location.replace(new URLSearchParams(location.search).get('next')==='/plans'?'/plans':'/app');
 }catch(e){if(error)error.textContent=e.message}
}
async function onGoogleSignIn(){
 const host=$('#google');
 if(!host||googleStarted)return;
 googleStarted=true;
 try{
  const cfg=await api('/api/auth/google');
  if(!cfg||!cfg.clientId)return;
  await new Promise((ok,fail)=>{const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client?hl=he';s.async=true;s.defer=true;s.onload=ok;s.onerror=fail;document.head.appendChild(s)});
  if(!window.google||!google.accounts||!google.accounts.id)throw new Error('no gsi');
  google.accounts.id.initialize({client_id:cfg.clientId,callback:onGoogleCredential,ux_mode:'popup',auto_select:false,locale:'he'});
  google.accounts.id.renderButton(host,{type:'standard',theme:'filled_black',size:'large',shape:'pill',text:'continue_with',locale:'he',width:300});
  host.hidden=false;
 }catch(e){googleStarted=false}
}
if(page==='auth'){
 const error=$('.auth-note');
 const params=new URLSearchParams(location.search);
 if(error&&params.get('error')){
  // Say which step failed. The server sends r=state|token|signin, and a bare
  // error with no r is a failure we did not classify.
  const reasons={
   state:'ההתחברות לא הושלמה כי הדפדפן חסם את קובץ הזיהוי הזמני. נסו שוב, ואם זה חוזר פתחו את הדף בדפדפן רגיל ולא מתוך אפליקציה.',
   token:'גוגל החזיר תשובה שלא התקבלה אצלנו. נסו שוב מההתחלה.',
   signin:'ההתחברות נעצרה בהקמת החשבון. נסו שוב בעוד רגע.'
  };
  const r=params.get('r')||'';
  error.textContent=reasons[r]||'ההתחברות עם Google לא הושלמה. נסו שוב.';
  error.setAttribute('data-r',r);
 }
 api('/api/me').then(d=>session(d.user)).catch(()=>{});
}

function inline(text){
 const pattern=/`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|_([^_\n]+)_|https?:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.\w+|\d+(?:[.,:]\d+)*/g;
 let pos=0,html='';
 for(const m of text.matchAll(pattern)){
  html+=esc(text.slice(pos,m.index));pos=m.index+m[0].length;
  if(m[1])html+='<code dir="ltr">'+esc(m[1])+'</code>';
  else if(m[2])html+='<a href="'+esc(m[3])+'" rel="noopener noreferrer" target="_blank"><bdi>'+esc(m[2])+'</bdi></a>';
  else if(m[4])html+='<strong>'+esc(m[4])+'</strong>';
  else if(m[5]||m[6])html+='<em>'+esc(m[5]||m[6])+'</em>';
  else html+=ltr(m[0])
 }
 return html+esc(text.slice(pos))
}
function markdown(text){
 const lines=text.replace(/\r\n?/g,'\n').split('\n'),fence=/^\s*(`{3,}|~{3,})(.*)$/;
 const list=/^\s*([-+*]|\d+[.)])\s+(.*)/,heading=/^#{1,6}\s+(.+)/;
 const split=s=>s.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
 const tab=i=>lines[i]?.includes('|')&&lines[i+1]?.includes('|')&&split(lines[i+1]).every(s=>/^:?-{2,}:?$/.test(s));
 let html='',i=0;
 while(i<lines.length){
  const s=lines[i];if(!s.trim()){i++;continue}
  if(fence.test(s)){
   const codes=[],langs=[];
   while(i<lines.length&&fence.test(lines[i])){
    const [,mark,lang]=lines[i++].match(fence),body=[];
    if(lang.trim())langs.push(lang.trim());
    const end=new RegExp('^\\s*'+mark[0]+'{'+mark.length+',}\\s*$');
    while(i<lines.length&&!end.test(lines[i]))body.push(lines[i++]);
    codes.push(body.join('\n'));i++;
    while(i<lines.length&&!lines[i].trim())i++
   }
   html+='<div class="panel" dir="ltr"><div class="row"><span>'+esc([...new Set(langs)].join(' / ')||'קוד')+'</span><button>העתקה</button></div><pre dir="ltr">'+esc(codes.join('\n\n')).replace(/^\n/,'\n\n')+'</pre></div>'
  }else if(heading.test(s)){const tag=s.startsWith('# ')?'h2':'h3';html+='<'+tag+'>'+inline(s.match(heading)[1])+'</'+tag+'>';i++}
  else if(list.test(s)){
   const tag=/^\s*\d/.test(s)?'ol':'ul';html+='<'+tag+'>';
   while(i<lines.length&&list.test(lines[i])&&(/^\s*\d/.test(lines[i])===(tag==='ol')))html+='<li>'+inline(lines[i++].match(list)[2])+'</li>';
   html+='</'+tag+'>'
  }else if(tab(i)){
   html+='<table><thead><tr>'+split(s).map(c=>'<th>'+inline(c)+'</th>').join('')+'</tr></thead><tbody>';i+=2;
   while(i<lines.length&&lines[i].includes('|')&&!fence.test(lines[i]))html+='<tr>'+split(lines[i++]).map(c=>'<td>'+inline(c)+'</td>').join('')+'</tr>';
   html+='</tbody></table>'
  }else if(/^>/.test(s)){html+='<blockquote>'+inline(s.replace(/^> ?/,''))+'</blockquote>';i++}
  else{
   const paragraph=[lines[i++]];
   while(i<lines.length&&lines[i].trim()&&!fence.test(lines[i])&&!list.test(lines[i])&&!heading.test(lines[i])&&!/^>/.test(lines[i])&&!tab(i))paragraph.push(lines[i++]);
   html+='<p>'+inline(paragraph.join('\n'))+'</p>'
  }
 }
 return html
}
let resetReply=null;
async function stream(reader,append,meta){
 const decoder=new TextDecoder();let rest='';
 while(true){
  const {value,done}=await reader.read();
  rest+=decoder.decode(value,{stream:!done});
  const parts=rest.split(/\r?\n/);rest=done?'':parts.pop();
  for(const line of parts){
   if(!line.startsWith('data:'))continue;
   const data=line.slice(5).trim();
   if(data==='[DONE]'){reader.cancel().catch(()=>{});return}
   if(data){const item=JSON.parse(data);
    if(item.reset){try{if(typeof resetReply==='function')resetReply()}catch(e){}}
    else if(typeof item.t==='string')append(item.t);else if(meta)meta(item)}
  }
  if(done)throw new Error()
 }
}
async function readPdf(bytes){
 const raw=Array.from(bytes,b=>String.fromCharCode(b)).join('');
 const result=[];
 if(!raw.startsWith('%PDF-')||raw.includes('/Encrypt'))return '';
 for(const m of raw.matchAll(/<<(.*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)){
  let body=m[2];
  if(m[1].includes('FlateDecode')){
   try{
    const data=Uint8Array.from(body,c=>c.charCodeAt(0));
    const unpacked=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    body='';
    while(true){const {value,done}=await unpacked.read();if(done)break;if(body.length+value.length>3000000){await unpacked.cancel();return ''}body+=Array.from(value,b=>String.fromCharCode(b)).join('')}
   }catch{continue}
  }
  for(const block of body.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)){
   const chunks=[];
   for(const token of block[1].matchAll(/\(((?:\\.|[^\\()])*)\)|<([0-9a-fA-F]+)>/g)){
    const str=token[1]!==undefined?token[1].replace(/\\([0-7]{1,3}|.)/g,(_,c)=>/^\d/.test(c)?String.fromCharCode(parseInt(c,8)):c):token[2].replace(/../g,h=>String.fromCharCode(parseInt(h,16)));
    if(str.startsWith('\xfe\xff'))chunks.push(new TextDecoder('utf-16be').decode(Uint8Array.from(str,c=>c.charCodeAt(0))));
    else if(/^[\x20-\x7e\s]+$/.test(str))chunks.push(str)
   }
   if(chunks.length)result.push(chunks.join(''))
  }
 }
 return result.join('\n').trim()
}
async function attachment(file){
 const isImage=/^image\//.test(file.type||'')||/\.(png|jpe?g|gif|webp|heic|heif)$/i.test(file.name);
 if(isImage){
  if(file.size>4194304)throw Error('גודל התמונה המרבי הוא 4 מגה־בייט.');
  const dataUrl=await new Promise((resolve,reject)=>{
   const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(Error('קריאת התמונה נכשלה.'));r.readAsDataURL(file)
  });
  return {name:file.name,dataUrl:dataUrl,prefix:''}
 }
 if(file.size>1048576)throw Error('גודל הקובץ המרבי הוא מגה־בייט אחד.');
 if(/^(audio)\//.test(file.type||'')||/\.(mp3|m4a|wav|ogg|opus|webm)$/i.test(file.name)){
  if(file.size>8388608)throw Error('גודל ההקלטה המרבי הוא 8 מגה־בייט.');
  const dataUrl=await new Promise((resolve,reject)=>{
   const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(Error('קריאת ההקלטה נכשלה.'));r.readAsDataURL(file)
  });
  const out=await api('/api/transcribe',{audio:dataUrl});
  if(!out||!out.text)throw Error('לא הצלחתי לתמלל את ההקלטה.');
  return {name:file.name,prefix:'',transcript:out.text}
 }
 if(/^(video)\//.test(file.type||'')||/\.(mp4|mov)$/i.test(file.name))throw Error('וידאו עוד לא נתמך — אפשר לשלוח תמונה, קובץ טקסט או הקלטה קולית.');
 if(!/\.(txt|md|csv|json|html|js|py|pdf)$/i.test(file.name))throw Error('אפשר לצרף רק קובצי טקסט או מסמך עם טקסט קריא.');
 const bytes=await new Promise((resolve,reject)=>{
  const r=new FileReader();r.onload=()=>resolve(new Uint8Array(r.result));r.onerror=()=>reject(Error('קריאת הקובץ נכשלה.'));r.readAsArrayBuffer(file)
 });
 let text;
 try{text=/\.pdf$/i.test(file.name)?await readPdf(bytes):new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{}
 if(!text?.trim()||/[\x00-\x08\x0e-\x1f]/.test(text))throw Error('לא נמצא טקסט קריא. אפשר להדביק את הטקסט ישירות בשיחה.');
 const mark='`'.repeat((text.match(/`+/g)||[]).reduce((n,s)=>Math.max(n,s.length+1),3));
 return {name:file.name,prefix:mark+file.name.replace(/[`\r\n]/g,' ')+'\n'+text+'\n'+mark+'\n\n'}
}
async function archive(email){
 const key=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(email)))).join('.');
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(reject,4000);
  const req=indexedDB.open('novax.chats',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('threads');
  req.onerror=req.onblocked=reject;
  req.onsuccess=()=>{
   const db=req.result,store=()=>db.transaction('threads','readwrite').objectStore('threads');
   const read=store().get(key);
   read.onerror=reject;
   read.onsuccess=()=>{clearTimeout(timer);resolve({items:read.result||[],save:items=>{try{store().put(items,key).onerror=()=>toast('שמירת השיחות נכשלה.')}catch{toast('שמירת השיחות נכשלה.')}}})}
  }
 })
}


if(page==='app'){
 const desktop=matchMedia('(min-width:1024px)'),drawer=$('#drawer'),thread=$('#thread'),scroll=$('#scroll'),input=$('textarea'),notice=$('#notice'),options=$('#options'),file=$('[type=file]'),engine=$('#engine'),avatar=$('#avatar'),menu=$('#userMenu'),searchBtn=$('#search');
 let store={items:[],save(){}},active=null,selected='',available=[],running=null,stopped=false,attached=null,reading=false,usage={},ready=false,follow=true,quota='',canUpgrade=true;
// ---- Chats belong to the account ------------------------------------------
// The browser keeps a local copy so the list is there instantly and offline,
// and the server copy is what makes the same conversation appear on every
// device. One endpoint does both directions: send what changed here, get back
// everything that changed elsewhere.
let chatSync={email:'',busy:false,cursor:'',timer:0,failed:false,queue:[]};
function chatStamp(){return new Date().toISOString()}
function slimChat(c){
 return {id:c.id,title:c.title||'',deleted:Boolean(c.deleted),updatedAt:c.updatedAt||chatStamp(),
  messages:(c.messages||[]).map(m=>({id:m.id||'',role:m.role,content:m.content||'',at:m.at||0,attachment:m.attachment||'',prompt:m.prompt||''}))}
}
function mergeChat(local,remote){
 let added=false;
 const have=new Set((local.messages||[]).map(m=>m.id||('x'+m.role+(m.content||'').slice(0,40))));
 (remote.messages||[]).forEach(m=>{
  const key=m.id||('x'+m.role+(m.content||'').slice(0,40));
  if(have.has(key))return;have.add(key);(local.messages=local.messages||[]).push(m);added=true;
 });
 if(remote.deleted)local.deleted=true;
 if(remote.title&&!local.title)local.title=remote.title;
 if(!local.updatedAt||new Date(remote.updatedAt)>new Date(local.updatedAt))local.updatedAt=remote.updatedAt;
 return added;
}
async function syncChats(){
 if(!chatSync.email||chatSync.busy)return;
 chatSync.busy=true;
 try{
  // A deleted chat is gone from the list, so its tombstone travels in a queue of
  // its own until the server has it.
  const outgoing=store.items.filter(c=>c.dirty).map(slimChat).concat(chatSync.queue);
  const r=await fetch('/api/chats/sync',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({since:chatSync.cursor||null,chats:outgoing})});
  if(!r.ok)throw new Error('sync '+r.status);
  const j=await r.json();
  chatSync.cursor=j.now||chatStamp();chatSync.failed=false;
  chatSync.queue=[];
  store.items.forEach(c=>{if(c.dirty)c.dirty=false});
  let touchedActive=false,changed=false;
  (j.chats||[]).forEach(rc=>{
   let local=store.items.find(x=>x.id===rc.id);
   if(!local){local={id:rc.id,title:rc.title,messages:[],updatedAt:rc.updatedAt,deleted:Boolean(rc.deleted)};mergeChat(local,rc);store.items.unshift(local);changed=true;if(active===local)touchedActive=true;return}
   const added=mergeChat(local,rc);
   if(added||rc.deleted)changed=true;
   if(active===local&&added)touchedActive=true;
  });
  store.items=store.items.filter(c=>!c.deleted);
  if(changed){try{store.save(store.items)}catch{}historyList()}
  if(touchedActive&&active)renderThread(active);
 }catch(e){chatSync.failed=true}
 finally{chatSync.busy=false}
}
function startChatSync(email){
 chatSync.email=email;
 chatSync.cursor=pref('chatsSync')||'';
 const tick=()=>{try{const c=chatSync.cursor;if(c)pref('chatsSync',c)}catch{};syncChats()};
 chatSync.timer=setInterval(()=>{if(document.visibilityState==='visible')tick()},4000);
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')tick()});
 window.addEventListener('focus',tick);window.addEventListener('online',tick);
 syncChats();
}

 let searchOn=pref('search')==='1',sources=[];
 function popup(btn,box,open){box.hidden=!open;btn.setAttribute('aria-expanded',open)}
 function dismiss(){popup(engine,options,false);popup(avatar,menu,false)}
 function openDrawer(open){
  dismiss();document.body.classList.toggle('open',open);
  $('#drawerBtn').setAttribute('aria-expanded',open);
  const overlay=open&&!desktop.matches;
  $('#shade').hidden=!overlay;
  $('main').inert=$('header').inert=overlay;
  if(overlay)$('#closeDrawer').focus();
  else if(!open&&drawer.contains(document.activeElement))$('#drawerBtn').focus()
 }
 openDrawer(desktop.matches);desktop.onchange=()=>openDrawer(desktop.matches);
 $('#drawerBtn').onclick=()=>openDrawer(!document.body.classList.contains('open'));
 $('#shade').onclick=$('#closeDrawer').onclick=()=>openDrawer(false);
 avatar.onclick=()=>popup(avatar,menu,menu.hidden);
 engine.onclick=()=>popup(engine,options,options.hidden);
 document.addEventListener('click',e=>{
  if(!e.target.closest('#avatar,#userMenu'))popup(avatar,menu,false);
  if(!e.target.closest('#engine,#options'))popup(engine,options,false)
 });
 function controls(){
  const blocked=!usage.unlimited&&usage.remaining===0,on=!!running;
  $('fieldset').disabled=!ready||blocked;
  // The box stays usable while an answer streams: he can type the next message
  // and the draft survives. Only sending is blocked, and the button is the stop
  // button in the meantime.
  input.disabled=false;
  $('#attach').disabled=on;engine.disabled=on;searchBtn.disabled=on;
  const btn=$('#send');
  const want=on?'stop':'send';
  if(btn.dataset.mode!==want){btn.dataset.mode=want;btn.innerHTML=icon(want);btn.classList.toggle('stopping',on)}
  btn.setAttribute('aria-label',on?'עצירה':'שליחה');
  btn.disabled=!on&&(reading||(!attached&&!input.value.trim())||!ready||blocked);
  if(blocked)notice.innerHTML=esc(quota||'מכסת ההודעות להיום הסתיימה.')+(canUpgrade?' <a href="/plans">שדרג</a>':'')
 }
 function resize(){input.style.height='auto';input.style.height=input.scrollHeight+2+'px';controls()}
 input.oninput=resize;
 function meters(){
  const today=$('#today'),chip=$('#whoPlan');
  if(usage.unlimited){
   if(chip)chip.textContent='ללא הגבלה';
   if(today){today.textContent='';today.hidden=true}
   const meterEl=$('#meter');if(meterEl)meterEl.hidden=true;
  }else if(usage.mode==='weekly'){
   if(today){today.hidden=false;today.innerHTML='נשארו '+ltr(num(usage.percent))+'% מהיתרה השבועית'}
  }else{
   if(today){today.hidden=false;today.innerHTML=ltr(num(usage.used))+' מתוך '+ltr(num(usage.limit))+' הודעות היום'}
  }
  const meter=$('#meter');if(meter)meter.hidden=true;
  controls()
 }
 async function status(){
  try{usage=await api('/api/status');quota=usage.message||'';canUpgrade=true;meters()}
  catch(e){retry($('#meter'),e,status)}
 }
 // A tab that was left open keeps the quota it was given. Read it again when
 // the tab comes back, so a plan or exemption change lands without a reload.
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)status()});
 addEventListener('focus',()=>status());
 async function engines(){
  options.textContent='בטעינה…';
  try{
   available=(await api('/api/engines')).engines||[];
   const open=available.filter(e=>e.available&&!e.locked);
   const saved=available.find(e=>e.id===pref('engine')&&e.available&&!e.locked);
   selected=(saved||open[0])?.id||'';
   choices()
  }catch(e){retry(options,e,engines)}
 }
 function choices(){
  const cur=available.find(e=>e.id===selected);
  engine.textContent=cur?cur.name:'בחר מנוע';
  engine.classList.toggle('locked',!!(cur&&cur.locked));
  options.innerHTML=[...available].map(e=>{
   const reset=e.resetAt&&Number.isFinite(Date.parse(e.resetAt))?new Intl.DateTimeFormat('he-IL',{dateStyle:'medium',timeStyle:'short'}).format(new Date(e.resetAt)):'—';
   const off=!e.available||e.locked;
   const tag=e.locked?'<small class="lock">'+icon('lock')+esc(e.minPlanName)+'</small>':'';
   return '<button value="'+esc(e.id)+'" '+(off?'disabled':'')+' aria-pressed="'+(selected===e.id)+'">'+(selected===e.id?'✓ ':'')+esc(e.name)+tag+'<small>'+esc(e.desc||'')+'</small>'+(!e.available?'<small>לא זמין · חזרה '+esc(reset)+'</small>':'')+'</button>'
  }).join('')+(available.length?'':'<small>אין מנועים לבחירה ידנית.</small>')
 }
 options.onclick=e=>{const b=e.target.closest('button[value]');if(!b||b.disabled)return;selected=b.value;pref('engine',selected);choices();dismiss();input.focus()};
 function searchState(){searchBtn.setAttribute('aria-pressed',searchOn?'true':'false');searchBtn.classList.toggle('on',searchOn)}
 searchState();
 searchBtn.onclick=()=>{searchOn=!searchOn;pref('search',searchOn?'1':'0');searchState();input.focus()};
 function attach(value){
  attached=value;const chip=$('#attachment');chip.hidden=!value;chip.replaceChildren();
  if(value){chip.innerHTML=ltr(value.name)+'<button aria-label="הסרת קובץ">'+icon('close')+'</button>';$('button',chip).onclick=()=>attach(null)}
  controls()
 }
 $('#attach').onclick=()=>file.click();
 file.onchange=async()=>{
  if(!file.files.length)return;
  reading=true;controls();notice.textContent='הקובץ בטעינה…';
  try{
   const got=await attachment(file.files[0]);
   if(got&&got.transcript){input.value=(input.value?input.value+' ':'')+got.transcript;resize();notice.textContent='';}
   else attach(got);
   notice.textContent=''
  }
  catch(e){notice.textContent=e.message}
  finally{reading=false;file.value='';controls()}
 };
 function historyList(){
  store.items=store.items.filter(c=>!c.deleted);
  $('#history').innerHTML=store.items.map((item,i)=>'<div class="row '+(item===active?'active':'')+'"><button value="'+i+'">'+esc(item.title)+'</button><button class="icon" value="'+i+'" aria-label="מחיקת שיחה">'+icon('close')+'</button></div>').join('')||'<small>אין שיחות קודמות.</small>'
 }
 function add(turn){
  const el=document.createElement('div');
  if(turn.role==='user'){
   el.className='question';
   const label=turn.attachment;
   if(label){el.innerHTML='<span class="chip">'+ltr(label)+'</span><br>';el.append(turn.prompt||'')}
   else el.textContent=turn.content
  }
  else{el.className='answer';el.setAttribute('aria-live','polite');el.innerHTML=markdown(turn.content);if(turn.content)setTimeout(()=>actionsFor(el,()=>el.innerText),0)}
  thread.append(el);return el
 }
 function bottom(){if(follow)scroll.scrollTop=scroll.scrollHeight}
 scroll.addEventListener('scroll',()=>follow=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<36);
 function empty(){ $('#empty').hidden=$('#hint').hidden=!!thread.childElementCount }
 function renderThread(item){
  thread.replaceChildren();(item?.messages||[]).forEach(add);empty();follow=true;bottom()
 }
 function choose(item){
  if(running||reading){toast('צריך להמתין לסיום או לעצור את התשובה.');return}
  active=item;pref('last',item?.id||'');thread.replaceChildren();item?.messages.forEach(add);
  notice.textContent='';input.value='';attach(null);resize();empty();historyList();follow=true;
  if(!desktop.matches)openDrawer(false);bottom();if(desktop.matches)input.focus()
 }
 $('#fresh').onclick=()=>choose(null);
 $('#history').onclick=async e=>{
  const b=e.target.closest('button');if(!b||running||reading)return;
  const item=store.items[Number(b.value)];
  if(!b.classList.contains('icon'))return choose(item);
  const yes=await askConfirm({title:'למחוק את השיחה?',body:'השיחה תימחק מכל המכשירים שבהם החשבון מחובר, ולא ניתן יהיה לשחזר אותה.',confirmLabel:'מחיקה',cancelLabel:'ביטול'});
  if(yes){
   item.deleted=true;item.updatedAt=chatStamp();item.dirty=true;
   chatSync.queue.push(slimChat(item));
   store.items=store.items.filter(t=>t!==item);try{store.save(store.items)}catch{}
   if(active===item)choose(null);else historyList();
   syncChats()
  }
 };
 $$('#ideas button').forEach(b=>b.onclick=()=>{input.value=b.textContent+' ';resize();input.focus()});
 thread.onclick=async e=>{
  const btn=e.target.closest('.panel button');if(!btn)return;
  try{await navigator.clipboard.writeText($('pre',btn.closest('.panel')).textContent);btn.textContent='הועתק';setTimeout(()=>btn.textContent='העתקה',2000)}
  catch{toast('לא ניתן להעתיק כרגע.')}
 };
 function save(user,answer,title){
  if(!active)active={id:Date.now().toString(36),title:title.slice(0,64),messages:[],updatedAt:chatStamp()};
  active.messages.push(user,answer);
  active.updatedAt=chatStamp();active.dirty=true;
  store.items=[active,...store.items.filter(t=>t!==active)];
  store.save(store.items);pref('last',active.id);historyList();syncChats()
 }
 // Place results come as real OpenStreetMap entries: name, address, a map link
 // and the source. Nothing is invented, and no rating is shown until a rated
 // source is connected.
 function placeCards(list){
  const rows=list.map(p=>'<article class="place-card"><div class="place-head"><b>'+esc(p.name)+'</b>'+(p.kind?'<small>'+esc(p.kind)+'</small>':'')+'</div>'+
   (p.address?'<p class="place-addr">'+esc(p.address)+'</p>':'')+
   '<div class="place-foot"><a href="'+esc(p.link)+'" target="_blank" rel="noopener">פתיחה במפות</a>'+
   '<a href="'+esc(p.osm)+'" target="_blank" rel="noopener" class="src">'+esc(p.source||'OpenStreetMap')+'</a></div></article>').join('');
  return '<div class="places" dir="rtl">'+rows+'</div>';
 }
 function actionsFor(el,getText){
  if(!el||el.nextElementSibling&&el.nextElementSibling.classList.contains('answer-actions'))return;
  const row=document.createElement('div');row.className='answer-actions';
  const b=(act,label,key)=>'<button type="button" data-act="'+act+'" aria-label="'+label+'" title="'+label+'">'+icon(key)+'</button>';
  row.innerHTML=b('copy','העתקת התשובה','copy')+b('like','אהבתי','up')+b('dislike','לא אהבתי','down')+b('speak','הקראה','speaker')+b('share','שיתוף','share');
  row.onclick=async e=>{
   const btn=e.target.closest('button[data-act]');if(!btn)return;
   const act=btn.dataset.act,text=(getText()||'').trim();
   if(act==='copy'){
    try{await navigator.clipboard.writeText(text);toast('התשובה הועתקה')}catch{toast('לא ניתן להעתיק כרגע.')}
   }else if(act==='like'||act==='dislike'){
    const other=$('[data-act="'+(act==='like'?'dislike':'like')+'"]',row);
    const on=btn.getAttribute('aria-pressed')!=='true';
    btn.setAttribute('aria-pressed',on?'true':'false');if(other)other.setAttribute('aria-pressed','false');
    pref('feedback.'+act,on?'1':'0');if(on)toast(act==='like'?'תודה, נרשם':'נרשם, נשפר את זה')
   }else if(act==='speak'){
    if(!('speechSynthesis' in window)){toast('המכשיר הזה לא תומך בהקראה.');return}
    const was=btn.getAttribute('aria-pressed')==='true';
    speechSynthesis.cancel();
    if(was){btn.setAttribute('aria-pressed','false');return}
    const u=new SpeechSynthesisUtterance(text);u.lang='he-IL';u.rate=1;
    u.onend=()=>btn.setAttribute('aria-pressed','false');
    btn.setAttribute('aria-pressed','true');speechSynthesis.speak(u)
   }else if(act==='share'){
    try{
     if(navigator.share){await navigator.share({title:'NovaxAI',text})}
     else{await navigator.clipboard.writeText(text);toast('התשובה הועתקה לשיתוף')}
    }catch{}
   }
  };
  el.insertAdjacentElement('afterend',row);
 }
 function renderSources(el,list){
  if(!list||!list.length)return;
  const box=document.createElement('div');box.className='sources';
  box.innerHTML='<span class="label">'+icon('world')+'מקורות</span>'+list.map(r=>'<a href="'+esc(r.url)+'" target="_blank" rel="noopener noreferrer">'+esc(r.site||r.title||r.url)+'</a>').join('');
  el.insertAdjacentElement('afterend',box);
 }
 async function send(){
  if(!ready||running||reading||usage.remaining===0||(!input.value.trim()&&!attached))return;
  const original=input.value,content=(attached?.prefix||'')+original||(attached?.dataUrl?'מה יש בתמונה?':'');
  if(content.length>24000){notice.textContent='ההודעה והקובץ יחד חורגים ממגבלת התווים. קצרו את הטקסט ונסו שוב.';return}
  const stamp=Date.now(),tag=stamp.toString(36)+Math.random().toString(36).slice(2,7);
  const user={role:'user',content,id:'u'+tag,at:stamp},answer={role:'assistant',content:'',id:'a'+tag,at:stamp};
  if(attached)Object.assign(user,{attachment:attached.name,prompt:original});
  const body={messages:[...(active?.messages||[]),user].slice(-20).map(({role,content})=>({role,content:content.slice(0,24000)}))};
  if(selected)body.engine=selected;
  if(searchOn)body.search=true;
  if(attached&&attached.dataUrl)body.image=attached.dataUrl;
  running=new AbortController();stopped=false;dismiss();notice.textContent='';input.value='';sources=[];
  resize();
  const question=add(user),reply=add(answer);
  // If the server decides the engine recited its instructions, it says so and
  // starts the answer again; clear what was shown instead of mixing the two.
  resetReply=()=>{answer.content='';reply.innerHTML='';gotToken=false};
  reply.innerHTML='<span class="thinking" role="status"><i></i><i></i><i></i><em>'+(searchOn?'בודק באינטרנט…':'חושב…')+'</em></span>';
  empty();follow=true;bottom();
  let frame=0,complete=false,timedOut=false,gotToken=false;
  function update(){frame=0;reply.innerHTML=markdown(answer.content);bottom()}
  // A stalled engine must not leave the page sitting on the cursor forever.
  const guard=setTimeout(()=>{if(!gotToken){timedOut=true;try{running&&running.abort()}catch(e){}}},150000);
  try{
   let places=[];
   await api('/api/chat',body,reader=>stream(reader,t=>{if(!gotToken){gotToken=true;reply.classList.add('streaming')}clearTimeout(guard);answer.content+=t;if(!frame)frame=requestAnimationFrame(update)},item=>{if(item&&item.sources)sources=item.sources;if(item&&item.places)places=item.places}),running);
   if(places.length){reply.insertAdjacentHTML('beforeend',placeCards(places))}
   if(!answer.content.trim())throw new ApiError(0,{message:'לא התקבלה תשובה. נסו שוב.'});
   complete=true
  }catch(e){
   clearTimeout(guard);
   if(!stopped){
    notice.textContent=timedOut?'המנוע לא ענה בזמן. אפשר לנסות שוב או לבחור מנוע אחר.':(e.message||'החיבור נקטע. נסו שוב.');
    if(e.remaining===0){quota=e.message;canUpgrade=e.upgrade===true;usage.remaining=0;meters()}
    else if(e.upgrade)notice.insertAdjacentHTML('beforeend',' <a href="/plans">שדרג</a>')
   }
  }finally{
   clearTimeout(guard);
   cancelAnimationFrame(frame);reply.classList.remove('streaming');
   if(complete||(stopped&&answer.content)){
    update();actionsFor(reply,()=>reply.innerText);renderSources(reply,sources);
    save(user,answer,original.trim()||attached?.name||content);attach(null)
   }else{
    input.value=original;
    if(!answer.content){reply.remove();question.remove()}else update()
   }
   running=null;resize();empty();bottom();controls();
   if(complete||stopped){$('fieldset').disabled=true;ready=false;await status();ready=true;controls();engines()}
   if(desktop.matches&&!running)input.focus()
  }
 }
 $('#send').onclick=()=>{if(running){stopped=true;try{running.abort()}catch(e){}}else send()};
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){if(running)return;e.preventDefault();send()}};
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){dismiss();openDrawer(false)}
  if(!(e.ctrlKey||e.metaKey))return;
  if(e.code==='KeyK'){e.preventDefault();if(!desktop.matches)openDrawer(false);input.focus()}
  if(e.code==='KeyO'&&e.shiftKey){e.preventDefault();choose(null)}
 });
 async function init(){
  try{
   const me=await api('/api/me'),u=me.user;session(u);
   avatar.textContent=u.name?.[0]||'—';avatar.disabled=false;
   $('#who').innerHTML='<strong>'+esc(u.name)+'</strong><small class="mail">'+ltr(u.email)+'</small><div class="who-line"><span class="chip" id="whoPlan">'+esc(u.planName)+'</span><small id="today"></small></div>';
   usage=me.usage||{};meters();
   const loading=Promise.all([status(),engines()]);
   try{store=await archive(u.email)}catch{toast('שמירת שיחות לא זמינה כרגע.')}
   // Chats saved before this existed have no ids and live only here. Give them
   // ids and mark them for upload, so the first sign-in carries them into the
   // account instead of losing them.
   store.items.forEach(c=>{
    if(!c.updatedAt)c.updatedAt=chatStamp();
    (c.messages||[]).forEach((m,i)=>{
     if(!m.id)m.id='legacy'+i+Math.random().toString(36).slice(2,6);
     if(!m.at)m.at=new Date(c.updatedAt).getTime()||Date.now();
    });
    if(!pref('chatsSync'))c.dirty=true;
   });
   startChatSync(u.email);
   await loading;ready=true;choose(store.items.find(t=>t.id===pref('last'))||null)
  }catch(e){retry(notice,e,init);$('#who').textContent=$('#history').textContent=$('#meter').textContent='—'}
 }
 init()
}

// ---- Gift code, from the chat side menu -----------------------------------
if(page==='app'&&$('#giftOpen')){
 const giftBox=$('#gift'),giftForm=$('#giftForm'),giftInput=$('#giftCode'),giftMsg=$('#giftMsg'),upBox=$('#upgrade');
 const openGift=()=>{
  giftMsg.textContent='';giftMsg.className='gift-msg';giftInput.value='';
  giftBox.hidden=false;requestAnimationFrame(()=>giftBox.classList.add('on'));
  openDrawer(false);setTimeout(()=>giftInput.focus(),160);
 };
 const closeGift=()=>{giftBox.classList.remove('on');setTimeout(()=>{giftBox.hidden=true},240)};
 $('#giftOpen').onclick=openGift;
 $('#giftClose').onclick=closeGift;
 giftBox.onclick=e=>{if(e.target===giftBox)closeGift()};
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!giftBox.hidden)closeGift()});
 giftInput.oninput=()=>{giftInput.value=giftInput.value.toUpperCase().replace(/[^A-Z0-9-]/g,'')};
 function celebrate(out){
  $('#upPlan').textContent=out.planName||'Plus';
  $('#upDays').textContent=num(out.days||0);
  upBox.hidden=false;requestAnimationFrame(()=>upBox.classList.add('on'));
  $('#upDone').onclick=()=>location.reload();
 }
 giftForm.onsubmit=async e=>{
  e.preventDefault();
  const code=giftInput.value.trim();
  if(code.length<6){giftMsg.textContent='הקוד קצר מדי.';giftMsg.className='gift-msg bad';return}
  const btn=$('#giftSend'),label=btn.textContent;
  btn.disabled=true;btn.textContent='בודק…';
  try{
   const out=await api('/api/gift/redeem',{code});
   closeGift();celebrate(out);
  }catch(err){
   giftMsg.textContent=err.message;giftMsg.className='gift-msg bad';
  }finally{btn.disabled=false;btn.textContent=label}
 };
}
