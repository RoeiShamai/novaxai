'use strict';
let cycle='month',catalog,identity;
const money=v=>ltr(Number.isFinite(v)?'₪'+num(v):'—');
function comparison(plans){
 const rows=[['הודעות ביום',null],['כל המנועים',/כל המנועים/],['בחירה ידנית',/בחיר.*מנוע|בחירה ידנית/],['העלאת קבצים',/קבצים|צירוף קובץ/],['תשובות ארוכות',/תשובות ארוכות/],['עדיפות',/עדיפות|קדימות/],['תמיכה',/תמיכה/]];
 $('#compare').innerHTML='<table><thead><tr><th>יכולת</th>'+plans.map(p=>'<th>'+esc(p.name)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(([name,re])=>'<tr><th scope="row">'+name+'</th>'+plans.map(p=>'<td data-label="'+esc(p.name)+'">'+(re?esc(p.features?.find(f=>re.test(f))||'—'):ltr(num(p.dailyMessages)))+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
}
function draw(){
 const plans=['free','plus','pro'].map(id=>catalog.plans?.find(p=>p.id===id)).filter(Boolean);
 const annual=cycle==='year';
 $$('#cycle button').forEach(b=>b.setAttribute('aria-pressed',cycle===b.value));
 $('#payment').hidden=catalog.checkout!=='pending_processor'||!plans.length;
 $('#cards').innerHTML=plans.map(p=>{
  const free=p.id==='free',value=annual?p.priceYear:p.priceMonth;
  const label=free&&(identity||p.cta?.includes('חינם'))?(identity?'לשיחה':'הרשמה'):esc(p.cta);
  return '<article class="'+(p.badge?'pop':'')+'"><div class="row"><h3>'+esc(p.name)+'</h3>'+(p.badge?'<span class="chip">'+esc(p.badge)+'</span>':'')+'</div><p>'+esc(p.tagline)+'</p><div><div class="price">'+money(value)+' <small>'+(free?'לתמיד':annual?'לשנה':'לחודש')+'</small></div>'+(annual&&!free?'<small>'+money(Number.isFinite(value)?value/12:null)+' לחודש בממוצע</small>':'')+'</div><ul>'+(p.features||[]).map(f=>'<li>'+esc(f)+'</li>').join('')+'</ul><button class="btn" value="'+p.id+'">'+label+'</button></article>'
 }).join('')||'אין חבילות להצגה.';
 if($('#compare')){if(plans.length)comparison(plans);else $('#compare').textContent='אין חבילות להשוואה.'}
 $$('#cards button').forEach(b=>b.onclick=async()=>{
  if(b.value==='free'){location.href=identity?'/app':'/signup';return}
  if(!identity){location.href='/login?next=/plans';return}
  const buttons=$$('#cards button,#cycle button');
  buttons.forEach(x=>x.disabled=true);
  try{const data=await api('/api/checkout',{plan:b.value,cycle,promo:(document.getElementById('promoCode')?.value||'').trim().toUpperCase()});$('#receipt').textContent=data.message;toast(data.message)}
  catch(e){$('#receipt').textContent=e.message;toast(e.message)}
  finally{buttons.forEach(x=>x.disabled=false)}
 })
}
async function loadCatalog(){
 try{
  const [data,me]=await Promise.all([api('/api/plans'),api(page==='index'?'/api/status':'/api/me')]);
  catalog=data;identity=me.user;session(identity);
  if(page==='index'&&me.authed){
   const el=$('#landingMeter');
   if(el)el.innerHTML=me.unlimited?'ללא הגבלה':(me.mode==='weekly'?('נשארו '+ltr(num(me.percent))+'% מהיתרה השבועית'):('נשארו '+ltr(num(me.remaining))+' הודעות היום'));
  }
  draw()
 }catch(e){retry($('#cards'),e,loadCatalog);if($('#compare'))$('#compare').textContent=e.message}
}
async function profile(){
 function usageCard(u){
  if(!u)return '';
  if(u.unlimited)return '<article><h3>שימוש</h3><p>ללא הגבלה — חשבון מנהל.</p></article>';
  if(u.mode==='weekly'){
   const pct=Number.isFinite(u.percent)?u.percent:100;
   return '<article><h3>שימוש השבוע</h3><p>נשארו '+ltr(num(pct))+'% מהיתרה השבועית</p><progress aria-label="שימוש שבועי" max="100" value="'+esc(pct)+'"></progress><p class="muted">המכסה מתאפסת בכל שבוע.</p></article>';
  }
  if(u.unlimited)return '<article><h3>שימוש</h3><p>ללא הגבלה</p></article>';
  const weekly=u.mode==='weekly';
  const unit=weekly?'נקודות':'הודעות';
  const head=weekly?'שימוש השבוע':'שימוש היום';
  return '<article><h3>'+head+'</h3><p>'+ltr(num(u.used))+' מתוך '+ltr(num(u.limit))+' '+unit+'</p>'+(u.limit>0&&Number.isFinite(u.used)?'<progress aria-label="'+head+'" max="'+esc(u.limit)+'" value="'+esc(u.used)+'"></progress>':'')+'</article>';
 }
 const box=$('#profile');
 try{
  const {user,plan,usage:u}=await api('/api/me');session(user);
  box.innerHTML='<article><div class="row"><h3>'+esc(user.name)+'</h3><span class="chip">'+esc(user.planName)+'</span></div><p>'+ltr(user.email)+'</p><p>באתר מאז '+esc(date(user.created_at))+'</p></article>'+
  usageCard(u)+
  '<article><h3>החבילה שלי · '+esc(plan?.name)+'</h3><p>'+esc(plan?.tagline)+'</p><a href="/plans" class="btn primary">חבילות ושדרוג</a></article><div class="row"><button class="btn">התנתקות</button></div>';
  $('button.btn',box).onclick=()=>$('.logout').click()
 }catch(e){retry(box,e,profile)}
}
$$('#cycle button').forEach(b=>b.onclick=()=>{cycle=b.value;if(catalog)draw()});
if(page==='account')profile();else loadCatalog()
