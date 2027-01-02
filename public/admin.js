'use strict';
const tabs=['סקירה','משתמשים','מנועים','מבצעים','הגדרות'],board=$('#board');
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
 $('#people').innerHTML=table(['שם','דוא״ל','חבילה','שימוש היום','הצטרפות','כניסה אחרונה','פעולות'],state.users.filter(u=>(u.name+' '+u.email).toLowerCase().includes(query.toLowerCase())).map(u=>[
 esc(u.name),ltr(u.email),'<select aria-label="חבילה עבור '+esc(u.name)+'" data-user="'+u.id+'">'+state.plans.map(p=>option(p,u.plan)).join('')+'</select>',ltr(num(u.today)),date(u.created_at),date(u.last_login_at),
 '<button data-action="reset" value="'+u.id+'">איפוס מכסה</button><button data-action="delete" value="'+u.id+'">מחיקה</button>'
 ]))
}
function overview(){
 const day=v=>new Intl.DateTimeFormat('he-IL',{timeZone:'Asia/Jerusalem'}).format(v);
 const stats=[['משתמשים',num(state.users.length)],['הצטרפו היום',num(state.users.filter(u=>u.created_at&&day(new Date(u.created_at))===day(new Date())).length)],['הודעות היום',num(state.users.reduce((a,u)=>a+u.today,0))],['אחסון',storage(state.storage)]];
 return '<div class="grid">'+stats.map(([k,v])=>'<article>'+k+'<strong>'+v+'</strong></article>').join('')+'</div>'+[['chat','שיחות'],['signups','הרשמה']].map(([k,v])=>'<article class="row">'+v+toggle(k,state.switches[k],v)+'</article>').join('')
}
function engines(){
 return state.engines.map(e=>'<article><div class="row"><h3>'+esc(e.name)+'</h3><span class="chip">'+(e.configured?'מוגדר':'לא מוגדר')+'</span>'+(e.cooling?'<span class="chip">בהמתנה</span>':'')+toggle('engine_'+e.id,e.on,e.name)+'</div><p>'+esc(e.desc)+'</p>יתרה '+ltr(num(e.remaining)+' / '+num(e.limit))+(e.limit>0&&Number.isFinite(e.remaining)?'<progress aria-label="יתרה" max="'+esc(e.limit)+'" value="'+esc(e.remaining)+'"></progress>':'')+'</article>').join('')||'אין מנועים להצגה.'
}
function promos(){
 return '<form class="row"><label>קוד<input dir="ltr" name="code" required pattern="[A-Z0-9\\-]{3,24}" title="אותיות לטיניות גדולות, ספרות ומקפים בלבד"></label><label>אחוז הנחה<input type="number" name="percentOff" min="1" max="100" required></label><label>חבילה<select name="plan"><option value="">כל החבילות</option>'+state.plans.filter(p=>p.id!=='free').map(p=>option(p)).join('')+'</select></label><label>מכסת שימושים<input name="maxUses" type="number" required min="1"></label><button class="btn primary">יצירה</button></form>'+
 table(['קוד','הנחה','חבילה','שימושים','מצב'],state.promos.map(p=>[ltr(p.code),ltr(num(p.percent_off)+'%'),p.plan?planName(p.plan):'כל החבילות',ltr(num(p.uses)+' / '+num(p.max_uses)),toggle('promo:'+p.id,p.active,p.code)]))
}
function render(){
 $('.management nav').innerHTML=tabs.map((t,i)=>'<button aria-pressed="'+(i===current)+'" value="'+i+'">'+t+'</button>').join('');
 board.innerHTML='<h2>'+tabs[current]+'</h2>'+[overview,()=>'<input type="search" aria-label="חיפוש משתמשים" placeholder="חיפוש לפי שם או דוא״ל" value="'+esc(query)+'"><div id="people"></div>',engines,promos,()=>'<article>אתר · '+esc(state.site)+'<p>אחסון · '+storage(state.storage)+'</p>ניהול · '+ltr(state.admin)+'</article>'][current]();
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
  else mutate('switch',{key,on})
 }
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
 const id=Number(s.dataset.user),u=state.users.find(x=>x.id===id);
 if(confirm('לשנות את החבילה של '+u.email+' ל־'+s.selectedOptions[0].textContent+'?'))mutate('user',{id,action:'plan',plan:s.value});
 else s.value=u.plan
};
board.onsubmit=e=>{
 e.preventDefault();const v=Object.fromEntries(new FormData(e.target));
 if(!/^[A-Z0-9-]{3,24}$/.test(v.code))return toast('קוד לא תקין');
 mutate('promos',{code:v.code,percentOff:Number(v.percentOff),plan:v.plan||null,maxUses:Number(v.maxUses)})
};
load()
