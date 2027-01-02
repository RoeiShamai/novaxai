'use strict';
const tabs=['סקירה','משתמשים','מנועים','מבצעים','קודי מתנה','הגדרות'],board=$('#board');
let current=0,state,busy=false,query='';
const option=(p,id)=>'<option value="'+esc(p.id)+'" '+(p.id===id?'selected':'')+'>'+esc(p.name)+'</option>';
const planName=id=>esc(state.plans.find(p=>p.id===id)?.name);
function toggle(key,on,label){
 return '<button role="switch" aria-label="'+esc(label)+'" aria-checked="'+!!on+'" data-switch="'+esc(key)+'">'+(on?'פעיל':'כבוי')+'</button>'
}
function table(headers,rows){
 return rows.length?'<table><thead><tr>'+headers.map((h,i)=>'<th class="'+(i===1?'email':'')+'">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map((v,i)=>'<td data-label="'+headers[i]+'">'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table>':'<p>אין תוצאות להצגה.</p>'
}
function users(){
 $('#people').innerHTML='<div class="tbl users">'+table(['שם','דוא״ל','חבילה','שימוש היום','הצטרפות','כניסה אחרונה','פעולות'],state.users.filter(u=>(u.name+' '+u.email).toLowerCase().includes(query.toLowerCase())).map(u=>[
 esc(u.name),'<span class="mail" title="'+esc(u.email)+'">'+ltr(u.email)+'</span>','<span class="plan-edit"><select aria-label="חבילה עבור '+esc(u.name)+'" data-user="'+u.id+'">'+state.plans.map(p=>option(p,u.plan)).join('')+'</select><button class="save" data-save="'+u.id+'">שמירה</button></span>',ltr(num(u.today)),date(u.created_at),date(u.last_login_at),
 '<button data-action="reset" value="'+u.id+'">איפוס מכסה</button><button data-action="delete" value="'+u.id+'">מחיקה</button>'
 ]))+'</div>'
}
function overview(){
 const day=v=>new Intl.DateTimeFormat('he-IL',{timeZone:'Asia/Jerusalem'}).format(v);
 const stats=[['משתמשים',num(state.users.length)],['הצטרפו היום',num(state.users.filter(u=>u.created_at&&day(new Date(u.created_at))===day(new Date())).length)],['הודעות היום',num(state.users.reduce((a,u)=>a+u.today,0))],['אחסון',storage(state.storage)]];
 return '<div class="grid">'+stats.map(([k,v])=>'<article>'+k+'<strong>'+v+'</strong></article>').join('')+'</div>'+[['chat','שיחות'],['signups','הרשמה']].map(([k,v])=>'<article class="row">'+v+toggle(k,state.switches[k],v)+'</article>').join('')
}
function engines(){
 const cards=state.engines.map(e=>'<article><div class="row"><h3>'+esc(e.name)+'</h3><span class="chip">'+esc(e.plan||'')+'</span><span class="chip">'+(e.configured?'מחובר':'לא מחובר')+'</span>'+toggle('engine_'+e.id,e.on,e.name)+'</div><p>'+esc(e.desc)+'</p>'+(e.limit>0&&Number.isFinite(e.remaining)?'יתרה '+ltr(num(e.remaining)+' / '+num(e.limit))+'<progress aria-label="יתרה" max="'+esc(e.limit)+'" value="'+esc(e.remaining)+'"></progress>':'')+'</article>').join('')
 return cards+'<p class="hint">שני המנועים נענים מהמחשב הביתי כשהוא מחובר. כשהוא כבוי התשובות ממשיכות להינתן אוטומטית, בלי שהמשתמשים רואים הבדל.</p>'||'אין מנועים להצגה.'
}
function promos(){
 return '<form class="row"><label>קוד<input dir="ltr" name="code" required pattern="[A-Z0-9\\-]{3,24}" title="אותיות לטיניות גדולות, ספרות ומקפים בלבד"></label><label>אחוז הנחה<input type="number" name="percentOff" min="1" max="100" required></label><label>חבילה<select name="plan"><option value="">כל החבילות</option>'+state.plans.filter(p=>p.id!=='free').map(p=>option(p)).join('')+'</select></label><label>מכסת שימושים<input name="maxUses" type="number" required min="1"></label><button class="btn primary">יצירה</button></form>'+
 '<div class="tbl">'+table(['קוד','הנחה','חבילה','שימושים','מצב'],state.promos.map(p=>[ltr(p.code),ltr(num(p.percent_off)+'%'),p.plan?planName(p.plan):'כל החבילות',ltr(num(p.uses)+' / '+num(p.max_uses)),toggle('promo:'+p.id,p.active,p.code)]))+'</div>'
}
function gifts(){
 const paid=state.plans.filter(p=>p.id!=='free');
 const rows=(state.gifts||[]).map(g=>[
  ltr(esc(g.code)),
  planName(g.plan),
  ltr(num(g.days)+' יום'),
  ltr(num(g.uses)+' / '+num(g.max_uses)),
  toggle('gift:'+g.id,g.active,g.code),
  '<button data-copy="'+esc(g.code)+'">העתקה</button>'
 ]);
 return '<form class="row gift-form"><label>חבילה<select name="plan">'+paid.map(p=>option(p)).join('')+'</select></label><label>ימים<input type="number" name="days" value="30" min="1" max="3650" required></label><label>כמה קודים<input type="number" name="count" value="1" min="1" max="50" required></label><label>שימושים לכל קוד<input type="number" name="maxUses" value="1" min="1" max="1000" required></label><button class="btn primary">יצירת קודים</button></form>'+
 '<div class="tbl gifts">'+table(['קוד','חבילה','משך','שימושים','מצב',''],rows)+'</div>'
}
function render(){
 $('.management nav').innerHTML=tabs.map((t,i)=>'<button aria-pressed="'+(i===current)+'" value="'+i+'">'+t+'</button>').join('');
 board.innerHTML='<h2>'+tabs[current]+'</h2>'+[overview,()=>'<input type="search" aria-label="חיפוש משתמשים" placeholder="חיפוש לפי שם או דוא״ל" value="'+esc(query)+'"><div id="people"></div>',engines,promos,gifts,()=>'<article>אתר · '+esc(state.site)+'<p>אחסון · '+storage(state.storage)+'</p>ניהול · '+ltr(state.admin)+'</article>'][current]();
 if(current===1){users();$('input',board).oninput=e=>{query=e.target.value;users()}}
}
async function load(){
 try{if(!state)session((await api('/api/me')).user);state=await api('/api/admin/overview');render()}
 catch(e){retry(board,e,load);$('.management nav').replaceChildren()}
}
async function mutate(path,data){
 if(busy)return;
 busy=true;board.inert=true;
 try{await api('/api/admin/'+path,data);toast('השינוי נשמר');await load()}
 catch(e){toast(e.message);render()}
 finally{busy=false;board.inert=false}
}
$('.management nav').onclick=e=>{if(!busy&&e.target.matches('button')){current=Number(e.target.value);render()}};
board.onclick=e=>{
 const b=e.target.closest('button');if(!b)return;
 const key=b.dataset.switch;
 if(key){
  const on=b.getAttribute('aria-checked')!=='true';
  b.setAttribute('aria-checked',on);b.textContent=on?'פעיל':'כבוי';
  if(key.startsWith('promo:'))mutate('promos/toggle',{id:Number(key.slice(6)),active:on});
  else if(key.startsWith('gift:'))mutate('gifts/toggle',{id:Number(key.slice(5)),active:on});
  else mutate('switch',{key,on})
 }
 if(b.dataset.save){
  const cell=b.parentElement,sel=cell.querySelector('select');
  mutate('user',{id:Number(b.dataset.save),action:'plan',plan:sel.value});
  return
 }
 if(b.dataset.copy){if(navigator.clipboard)navigator.clipboard.writeText(b.dataset.copy).then(()=>toast('הקוד הועתק'),()=>toast('העתקה לא זמינה'));return}
 const action=b.dataset.action;
 if(action){
  const id=Number(b.value),u=state.users.find(x=>x.id===id);
  if(!confirm((action==='reset'?'לאפס את המכסה של ':'למחוק את החשבון של ')+u.email+'?'))return;
  if(action==='delete'&&!confirm('המחיקה סופית. לאשר מחיקה?'))return;
  mutate('user',{id,action,plan:u.plan})
 }
};
board.onchange=e=>{
 const s=e.target;if(!s.dataset.user)return;
 const u=state.users.find(x=>x.id===Number(s.dataset.user));
 const btn=s.parentElement&&s.parentElement.querySelector('[data-save]');
 if(btn)btn.classList.toggle('dirty',s.value!==u.plan);
};
board.onsubmit=e=>{
 e.preventDefault();const v=Object.fromEntries(new FormData(e.target));
 if(e.target.classList.contains('gift-form')){mutate('gifts',{plan:v.plan,days:Number(v.days),count:Number(v.count),maxUses:Number(v.maxUses)});return}
 if(!/^[A-Z0-9-]{3,24}$/.test(v.code))return toast('קוד לא תקין');
 mutate('promos',{code:v.code,percentOff:Number(v.percentOff),plan:v.plan||null,maxUses:Number(v.maxUses)})
};
load()
