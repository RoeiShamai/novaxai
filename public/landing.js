(function(){
  var hero=document.querySelector('.hero');
  if(hero){requestAnimationFrame(function(){hero.classList.add('in')});}
  // questions: the button owns the state, the CSS animates the panel open and shut
  document.querySelectorAll('.faq-q').forEach(function(btn){
    btn.addEventListener('click',function(){
      var item=btn.closest('.faq-item');if(!item)return;
      var open=item.classList.toggle('open');
      btn.setAttribute('aria-expanded',open?'true':'false');
    });
  });
  if(window.matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  // reveal on scroll
  var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.1,rootMargin:'0px 0px -6% 0px'});
  var targets=[];
  document.querySelectorAll('section h2, section article').forEach(function(el){targets.push(el)});
  document.querySelectorAll('.grid article').forEach(function(el,i){el.classList.add(i%3===1?'d2':i%3===2?'d3':'d1')});
  document.querySelectorAll('.faq-item').forEach(function(el,i){el.classList.add('rv');if(i%3===1)el.classList.add('d2');else if(i%3===2)el.classList.add('d3');targets.push(el)});
  targets.forEach(function(el){if(!el.classList.contains('rv'))el.classList.add('rv');io.observe(el)});
  // magnetic primary button
  document.querySelectorAll('.hero .btn').forEach(function(b){
    b.addEventListener('pointermove',function(e){
      var r=b.getBoundingClientRect();
      b.style.transform='translate('+((e.clientX-r.left-r.width/2)*.14)+'px,'+((e.clientY-r.top-r.height/2)*.2)+'px)';
    });
    b.addEventListener('pointerleave',function(){b.style.transform=''});
  });
})();
