window.B = (function(){
  const K='brava-staff';
  let tok=null; try{tok=JSON.parse(localStorage.getItem(K)||'null');}catch(e){}
  function save(t){tok=t;try{t?localStorage.setItem(K,JSON.stringify(t)):localStorage.removeItem(K);}catch(e){}}
  async function api(path,opt){
    opt=opt||{}; const h={'Content-Type':'application/json'}; if(tok)h.Authorization='Bearer '+tok.token;
    const r=await fetch(path,{method:opt.method||'GET',headers:h,body:opt.body?JSON.stringify(opt.body):undefined});
    const d=await r.json().catch(()=>({}));
    if(r.status===401&&path!=='/api/login'&&!opt.keep){save(null);location.reload();}
    if(!r.ok)throw new Error(d.error||'Error');
    return d;
  }
  let cfg=null;
  async function config(fresh){if(cfg&&!fresh)return cfg;try{const r=await fetch('/api/config',{cache:'no-store'});cfg=await r.json();}catch(e){cfg=cfg||{modules:{}};}cfg.modules=cfg.modules||{};return cfg;}
  const PAGE_MOD={'/cocina':'cocina','/barra':'barra','/host':'host','/mesero':'mesero','/delivery':'delivery'},NAMES={cocina:'Cocina',barra:'Barra',host:'Host',mesero:'Mesero',delivery:'Delivery'};
  const KINDS={admin:'Administrador',gerente:'Gerente',cocina:'Cocina',barra:'Barra',host:'Host',mesero:'Mesero',delivery:'Delivery',staff:'Equipo'};
  const page=()=>location.pathname.replace(/\/+$/,'')||'/';
  function screen(html){const w=document.createElement('div');w.className='login';w.innerHTML='<form onsubmit="return false"><img src="/logo.png" alt="">'+html+'</form>';document.body.appendChild(w);return w;}
  async function guard(){const m=PAGE_MOD[page()];if(!m)return true;
    const k=tok&&(tok.kind||tok.role);
    if(k&&!['admin','gerente','staff',m].includes(k)){
      const w=screen('<h1>'+NAMES[m]+'</h1><p style="color:#B9B9C8;font-size:17px;margin:0">Entraste como <b style="color:#fff">'+esc(tok.name||KINDS[k])+'</b> ('+KINDS[k]+'). Este usuario no abre la pantalla de '+NAMES[m]+'.</p>'+(PAGE_MOD['/'+k]?'<a class="btn grad" href="/'+k+'" style="min-height:54px">Ir a '+NAMES[k]+'</a>':'')+'<button class="btn ghost" type="button">Entrar con otro usuario</button>');
      w.querySelector('button').onclick=logout;return false;}
    const c=await config();if(c.modules[m]!==false)return true;
    screen('<h1>'+NAMES[m]+' apagada</h1><p style="color:#B9B9C8;font-size:17px;margin:0">Esta pantalla está apagada desde Administración → Ajustes → Áreas activas. Mientras tanto, las órdenes se manejan en el panel principal.</p><a class="btn grad" href="/admin" style="min-height:54px">Ir a Administración</a><a class="btn ghost" href="/">Panel del equipo</a>');return false;}
  function login(need,onReady){
    const go=async t=>{if(await guard()){onReady(t);if(need!=='admin')clock();}};
    if(tok&&(need!=='admin'||tok.role==='admin')){go(tok);return;}
    let mode='pin';
    const w=document.createElement('div');w.className='login';document.body.appendChild(w);
    function draw(err){
      const title=need==='admin'?'Administración':(NAMES[PAGE_MOD[page()]]||'Equipo');
      w.innerHTML='<form novalidate><img src="/logo.png" alt="La Parrilla Brava"><h1>'+title+'</h1>'+
        '<div class="lmode" role="group" aria-label="Cómo entrar"><button type="button" data-m="pin" aria-pressed="'+(mode==='pin')+'">PIN</button><button type="button" data-m="user" aria-pressed="'+(mode==='user')+'">Usuario y contraseña</button></div>'+
        (mode==='pin'?'<label for="pin" style="color:#9C9CAD;font-weight:600">Tu PIN</label><input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8" required>':
        '<input id="un" class="lin" type="text" autocomplete="username" autocapitalize="none" placeholder="Usuario" aria-label="Usuario" required><input id="pw" class="lin" type="password" autocomplete="current-password" placeholder="Contraseña" aria-label="Contraseña" required>')+
        '<button class="btn grad" type="submit" style="min-height:56px;font-size:18px">Entrar</button><div class="err" role="alert">'+esc(err||'')+'</div></form>';
      const f=w.querySelector('form');setTimeout(()=>{const i=w.querySelector('input');if(i)i.focus();},50);
      w.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{mode=b.dataset.m;draw();});
      f.onsubmit=async e=>{e.preventDefault();const er=w.querySelector('.err');er.textContent='';
        const body=mode==='pin'?{pin:f.querySelector('#pin').value}:{username:f.querySelector('#un').value,password:f.querySelector('#pw').value};
        try{const d=await api('/api/login',{method:'POST',body});
          if(need==='admin'&&d.role!=='admin'){er.textContent='Este usuario es de '+(KINDS[d.kind]||'equipo')+'. Administración necesita un administrador o gerente.';return;}
          save(d);w.remove();go(d);}catch(x){er.textContent=x.message;const i=f.querySelector('input[type=password]');if(i)i.select();}};
    }
    draw();
  }
  /* reloj de turno */
  let ck=null,ckT=null;
  const dur=ms=>{const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/3600)+':'+String(Math.floor(s/60)%60).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};
  async function clock(where){try{const d=await api('/api/clock/me',{keep:true});if(!d.personal)return;
    let el=document.getElementById('bclock');if(!el){el=document.createElement('button');el.id='bclock';el.type='button';el.className='bclock';(where||document.querySelector('header.top .sp')||document.body).insertAdjacentElement(where?'beforebegin':'afterend',el);
      el.onclick=async()=>{const on=!!ck;if(on&&!el.dataset.arm){el.dataset.arm=1;el.querySelector('span').textContent='¿Salir del turno? Toca otra vez';setTimeout(()=>{delete el.dataset.arm;paint();},3500);return;}
        delete el.dataset.arm;try{const r=await api('/api/clock/me',{method:'POST',body:{want:on?'out':'in'}});ck=r.action==='in'?r.shift:null;toast(r.action==='in'?'Turno empezado':'Turno terminado: '+dur(r.shift.hours*3600e3));paint();}catch(x){toast(x.message);}};}
    const off=Date.now()-new Date(d.now).getTime();ck=d.shift;
    function paint(){if(el.dataset.arm)return;el.classList.toggle('on',!!ck);el.innerHTML=ck?'<i></i><span>'+dur(Date.now()-off-new Date(ck.clock_in).getTime())+'</span><small>Salir</small>':'<i></i><span>Entrar turno</span>';}
    window.__ckPaint=paint;paint();clearInterval(ckT);ckT=setInterval(paint,1000);}catch(e){}}
  function logout(){save(null);location.reload();}
  function money(n){n=Number(n)||0;return '$'+(n%1?n.toFixed(2):n.toFixed(0));}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
  function mins(iso,now){return Math.max(0,Math.floor(((now?new Date(now):new Date())-new Date(iso))/60000));}
  function time(iso){return new Date(iso).toLocaleTimeString('es-PR',{hour:'numeric',minute:'2-digit'});}
  let ctx; function beep(){try{ctx=ctx||new (window.AudioContext||window.webkitAudioContext)();[0,.18,.36].forEach((t,i)=>{const o=ctx.createOscillator(),g=ctx.createGain();o.frequency.value=i===2?1320:880;o.connect(g);g.connect(ctx.destination);g.gain.setValueAtTime(.0001,ctx.currentTime+t);g.gain.exponentialRampToValueAtTime(.35,ctx.currentTime+t+.02);g.gain.exponentialRampToValueAtTime(.0001,ctx.currentTime+t+.16);o.start(ctx.currentTime+t);o.stop(ctx.currentTime+t+.18);});}catch(e){}}
  function unlockAudio(){try{ctx=ctx||new (window.AudioContext||window.webkitAudioContext)();ctx.resume();}catch(e){}}
  let tt;function toast(m){let t=document.querySelector('.toast');if(!t){t=document.createElement('div');t.className='toast';t.setAttribute('role','status');document.body.appendChild(t);}t.textContent=m;t.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>t.classList.remove('on'),1800);}
  return {clock,api,login,config,logout,money,esc,mins,time,beep,unlockAudio,toast,KINDS,get role(){return tok&&tok.role;},get kind(){return tok&&(tok.kind||tok.role);},get name(){return tok&&tok.name;}};
})();
