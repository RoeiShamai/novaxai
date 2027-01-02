(function(){
  // A custom pointer is decoration, never a requirement: with reduced motion,
  // a touch screen or a pen, the normal pointer is left alone.
  if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  if(!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  var dot=document.createElement('div'),ring=document.createElement('div');
  dot.className='cur-dot';ring.className='cur-ring';
  dot.setAttribute('aria-hidden','true');ring.setAttribute('aria-hidden','true');
  var x=-200,y=-200,rx=x,ry=y,on=false,raf=0;
  function place(px,py){dot.style.transform='translate3d('+px+'px,'+py+'px,0) translate(-50%,-50%)';
    ring.style.transform='translate3d('+px+'px,'+py+'px,0) translate(-50%,-50%)'}
  function loop(){rx+=(x-rx)*.16;ry+=(y-ry)*.16;
    ring.style.transform='translate3d('+rx+'px,'+ry+'px,0) translate(-50%,-50%)';
    raf=requestAnimationFrame(loop)}
  function stop(){on=false;document.body.classList.remove('nx-cur-on','cur-hot');cancelAnimationFrame(raf);raf=0}
  document.addEventListener('pointermove',function(e){
    if(e.pointerType&&e.pointerType!=='mouse'){if(on)stop();return}
    x=e.clientX;y=e.clientY;
    if(!on){on=true;rx=x;ry=y;place(x,y);
      if(!dot.isConnected){document.body.appendChild(dot);document.body.appendChild(ring)}
      document.body.classList.add('nx-cur-on');raf=requestAnimationFrame(loop);return}
    place(x,y);
  },{passive:true});
  document.addEventListener('pointerover',function(e){
    if(!on)return;
    document.body.classList.toggle('cur-hot',!!e.target.closest('a,button,summary,label,input,textarea,select'))},{passive:true});
  document.addEventListener('mouseleave',function(){if(on)stop()});
  window.addEventListener('blur',function(){if(on)stop()});
})();
