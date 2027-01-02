(function(){
  var reduce=false;
  try{reduce=window.matchMedia('(prefers-reduced-motion:reduce)').matches}catch(e){}

  /* ---------------- theme switch: the new colour spreads out of the button ---------------- */
  // The page's own script owns the switch (data-theme, storage, icon). This only
  // wraps that click in a view transition and grows a circle from the button, so
  // the new theme is revealed from where the finger or the mouse pressed.
  // No support, or reduced motion: the click goes through untouched.
  (function(){
    if(reduce)return;
    if(typeof document.startViewTransition!=='function')return;
    var skip=false;
    document.addEventListener('click',function(e){
      if(skip)return;
      var btn=e.target&&e.target.closest?e.target.closest('.theme,.js-theme'):null;
      if(!btn)return;
      if(e.defaultPrevented||e.button!==0)return;
      var rect=btn.getBoundingClientRect();
      var cx=rect.left+rect.width/2,cy=rect.top+rect.height/2;
      var maxR=Math.sqrt(Math.pow(Math.max(cx,window.innerWidth-cx),2)+Math.pow(Math.max(cy,window.innerHeight-cy),2));
      e.preventDefault();
      e.stopPropagation();
      var vt;
      try{
        vt=document.startViewTransition(function(){
          skip=true;
          try{btn.click()}catch(err){}
          skip=false;
        });
      }catch(err){skip=true;try{btn.click()}catch(e2){}skip=false;return}
      if(!vt||!vt.ready)return;
      vt.ready.then(function(){
        try{
          var anim=document.documentElement.animate(
            {clipPath:['circle(0px at '+cx+'px '+cy+'px)','circle('+maxR+'px at '+cx+'px '+cy+'px)']},
            {duration:820,easing:'cubic-bezier(.65,0,.35,1)',pseudoElement:'::view-transition-new(root)',fill:'both'}
          );
          if(anim&&anim.finished)anim.finished.catch(function(){});
        }catch(err){}
      }).catch(function(){});
    },true);
  })();

  /* ---------------- phone header menu: slide in and out like the reference ---------------- */
  (function(){
    var dlg=document.getElementById('navigation');
    if(!dlg)return;
    var reduce=false;
    try{reduce=window.matchMedia('(prefers-reduced-motion:reduce)').matches}catch(e){}
    var DUR=800;
    function openMenu(){
      if(dlg.open)return;
      dlg.classList.remove('nx-menu-out');
      dlg.showModal();
      if(reduce){dlg.classList.add('nx-menu-in');return}
      requestAnimationFrame(function(){requestAnimationFrame(function(){dlg.classList.add('nx-menu-in')})});
    }
    function closeMenu(){
      if(!dlg.open)return;
      if(reduce){dlg.classList.remove('nx-menu-in');dlg.close();return}
      dlg.classList.remove('nx-menu-in');
      setTimeout(function(){if(dlg.open)dlg.close()},DUR);
    }
    document.addEventListener('click',function(e){
      var t=e.target;
      if(!t||!t.closest)return;
      if(t.closest('[aria-controls="navigation"]')){e.preventDefault();e.stopPropagation();openMenu();return}
      if(t.closest('#navigation .close')){e.preventDefault();e.stopPropagation();closeMenu();return}
    },true);
    dlg.addEventListener('cancel',function(e){e.preventDefault();closeMenu()});
    dlg.addEventListener('close',function(){dlg.classList.remove('nx-menu-in')});
  })();

  /* ---------------- log out to the bottom of the chat drawer ---------------- */
  (function(){
    var drawer=document.getElementById('drawer');
    if(!drawer)return;
    var lo=drawer.querySelector('.logout');
    if(!lo)return;
    if(lo.parentElement===drawer)return;
    lo.setAttribute('data-nx-moved','1');
    if(!lo.querySelector('svg')){
      lo.insertAdjacentHTML('afterbegin','<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg>');
    }
    drawer.appendChild(lo);
  })();

  /* ---------------- scroll reveals on the inner pages ---------------- */
  // The landing page runs its own reveal in landing.js; this covers plans, login,
  // account and admin. Nothing is hidden unless this script runs, and anything the
  // observer misses is revealed a moment later, so content can never be lost.
  (function(){
    if(document.querySelector('.hero'))return;
    if(!('IntersectionObserver' in window))return;
    if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
    var els=[].slice.call(document.querySelectorAll('main > section, main h1'));
    if(!els.length)return;
    try{
      var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.08,rootMargin:'0px 0px -4% 0px'});
      els.forEach(function(el){el.classList.add('rv');io.observe(el)});
      setTimeout(function(){
        els.forEach(function(el){
          if(el.classList.contains('in'))return;
          var r=el.getBoundingClientRect();
          if(r.top<window.innerHeight&&r.bottom>0)el.classList.add('in');
        });
      },1200);
    }catch(err){els.forEach(function(el){el.classList.remove('rv')})}
  })();

  /* ---------------- custom pointer ---------------- */
  // A custom pointer is decoration, never a requirement: with reduced motion,
  // a touch screen or a pen, the normal pointer is left alone.
  if(reduce)return;
  if(!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  var dot=document.createElement('div'),ring=document.createElement('div');
  dot.className='cur-dot';ring.className='cur-ring';
  dot.setAttribute('aria-hidden','true');ring.setAttribute('aria-hidden','true');
  var x=-200,y=-200,rx=x,ry=y,on=false,raf=0,lastMove=0,lastWheel=0;
  function place(px,py){dot.style.transform='translate3d('+px+'px,'+py+'px,0) translate(-50%,-50%)';
    ring.style.transform='translate3d('+px+'px,'+py+'px,0) translate(-50%,-50%)'}
  function loop(){rx+=(x-rx)*.16;ry+=(y-ry)*.16;
    ring.style.transform='translate3d('+rx+'px,'+ry+'px,0) translate(-50%,-50%)';
    raf=requestAnimationFrame(loop)}
  function stop(){on=false;document.documentElement.classList.remove('nx-cur-on','cur-hot');cancelAnimationFrame(raf);raf=0}
  document.addEventListener('pointermove',function(e){
    if(e.pointerType&&e.pointerType!=='mouse'){if(on)stop();return}
    x=e.clientX;y=e.clientY;lastMove=Date.now();
    if(!on){on=true;rx=x;ry=y;place(x,y);
      if(!dot.isConnected){document.documentElement.appendChild(dot);document.documentElement.appendChild(ring)}
      document.documentElement.classList.add('nx-cur-on');raf=requestAnimationFrame(loop);return}
    place(x,y);
  },{passive:true});
  document.addEventListener('pointerover',function(e){
    if(!on)return;
    document.documentElement.classList.toggle('cur-hot',!!e.target.closest('a,button,summary,label,input,textarea,select'))},{passive:true});
  function snap(){rx=x;ry=y;place(x,y)}
  window.addEventListener('wheel',function(){lastWheel=Date.now()},{passive:true});
  window.addEventListener('scroll',function(){
    if(!on)return;
    // A scroll with no wheel and no pointer movement in the last moment is a
    // scrollbar drag: the browser never reports the pointer there, so the honest
    // thing is to hand the pointer back to the system until the mouse moves again.
    var t=Date.now();
    if(t-lastWheel>280&&t-lastMove>280){stop();return}
    snap();
  },{passive:true});
  window.addEventListener('resize',function(){if(on)snap()},{passive:true});
  document.addEventListener('mouseleave',function(){if(on)stop()});
  window.addEventListener('blur',function(){if(on)stop()});
  // The page fade-in leaves a transform on <body> with fill:both, and a transformed
  // body makes position:fixed descendants scroll with the page. Drop it once it has run.
  function clearPageTransform(){try{if(getComputedStyle(document.body).transform!=='none')document.body.style.animation='none'}catch(e){}}
  window.addEventListener('load',function(){setTimeout(clearPageTransform,420)});
  setTimeout(clearPageTransform,900);
})();
