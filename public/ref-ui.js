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
            {duration:520,easing:'cubic-bezier(.22,1,.36,1)',pseudoElement:'::view-transition-new(root)'}
          );
          if(anim&&anim.finished)anim.finished.catch(function(){});
        }catch(err){}
      }).catch(function(){});
    },true);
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
