(function(){
  var hero=document.querySelector('.hero');
  if(hero){requestAnimationFrame(function(){hero.classList.add('in')});}
  if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  // reveal on scroll
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.12});
  document.querySelectorAll('section h2, section article').forEach(function(el){el.classList.add('rv');io.observe(el)});
  // custom cursor
  if(!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
  var dot=document.createElement('div'),ring=document.createElement('div');
  dot.className='cur-dot';ring.className='cur-ring';
  document.body.appendChild(dot);document.body.appendChild(ring);document.body.classList.add('nx-cur');
  var x=innerWidth/2,y=innerHeight/2,rx=x,ry=y,shown=false;
  addEventListener('pointermove',function(e){
    x=e.clientX;y=e.clientY;
    if(!shown){shown=true;rx=x;ry=y;document.body.classList.remove('nx-cur')||document.body.classList.add('nx-cur')}
    dot.style.transform='translate3d('+(x)+'px,'+(y)+'px,0) translate(-50%,-50%)';
  },{passive:true});
  (function loop(){rx+=(x-rx)*.16;ry+=(y-ry)*.16;
    ring.style.transform='translate3d('+rx+'px,'+ry+'px,0) translate(-50%,-50%)';
    requestAnimationFrame(loop)})();
  document.addEventListener('pointerover',function(e){
    var t=e.target.closest('a,button,summary');document.body.classList.toggle('cur-hot',!!t)},{passive:true});
  // magnetic primary button
  document.querySelectorAll('.hero .btn').forEach(function(b){
    b.addEventListener('pointermove',function(e){
      var r=b.getBoundingClientRect();
      b.style.transform='translate('+((e.clientX-r.left-r.width/2)*.14)+'px,'+((e.clientY-r.top-r.height/2)*.2)+'px)';
    });
    b.addEventListener('pointerleave',function(){b.style.transform=''});
  });
})();
