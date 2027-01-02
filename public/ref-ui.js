(function(){
  if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  if(!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  var dot=document.createElement('div'),ring=document.createElement('div');
  dot.className='cur-dot';ring.className='cur-ring';
  document.body.appendChild(dot);document.body.appendChild(ring);document.body.classList.add('nx-cur');
  var x=innerWidth/2,y=innerHeight/2,rx=x,ry=y;
  addEventListener('pointermove',function(e){x=e.clientX;y=e.clientY;
    dot.style.transform='translate3d('+x+'px,'+y+'px,0) translate(-50%,-50%)';},{passive:true});
  (function loop(){rx+=(x-rx)*.16;ry+=(y-ry)*.16;
    ring.style.transform='translate3d('+rx+'px,'+ry+'px,0) translate(-50%,-50%)';requestAnimationFrame(loop)})();
  document.addEventListener('pointerover',function(e){
    document.body.classList.toggle('cur-hot',!!e.target.closest('a,button,summary,label,input,textarea,select'))},{passive:true});
})();
