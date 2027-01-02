(function(){
  var hero=document.querySelector('.hero');
  if(hero){requestAnimationFrame(function(){hero.classList.add('in')});}
  if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  // reveal on scroll
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.12});
  document.querySelectorAll('section h2, section article').forEach(function(el){el.classList.add('rv');io.observe(el)});
  // magnetic primary button
  document.querySelectorAll('.hero .btn').forEach(function(b){
    b.addEventListener('pointermove',function(e){
      var r=b.getBoundingClientRect();
      b.style.transform='translate('+((e.clientX-r.left-r.width/2)*.14)+'px,'+((e.clientY-r.top-r.height/2)*.2)+'px)';
    });
    b.addEventListener('pointerleave',function(){b.style.transform=''});
  });
})();
