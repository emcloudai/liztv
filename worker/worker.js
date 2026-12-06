// LizTV - live TV app for VIDAA TVs, running on Cloudflare Workers.
// Channel list comes from channels.json, rebuilt and link-checked by GitHub Actions.
// Settings (set at deploy): CHANNELS_URL, PROXY_SECRET

import { ICON_PNG } from "./icon.js";

const UA = "Mozilla/5.0 (Linux; VIDAA) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108 Safari/537.36";

async function sign(env, u) {
  const data = new TextEncoder().encode((env.PROXY_SECRET || env.CHANNELS_URL || "liztv") + "|" + u);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function proxyUrl(env, origin, u) {
  return `${origin}/p?u=${encodeURIComponent(u)}&k=${await sign(env, u)}`;
}

const CORS = { "Access-Control-Allow-Origin": "*" };

async function getChannels(env) {
  const r = await fetch(env.CHANNELS_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!r.ok) throw new Error("Channel list unavailable (" + r.status + ")");
  return r.json();
}

async function channelsResponse(env, origin) {
  const data = await getChannels(env);
  const channels = [];
  for (const ch of data.channels || []) {
    const streams = [];
    for (const s of ch.streams || []) {
      streams.push({ url: s.url, ok: s.ok, proxy: await proxyUrl(env, origin, s.url) });
    }
    channels.push({ name: ch.name, country: ch.country, group: ch.group, logo: ch.logo, live: ch.live, streams });
  }
  return new Response(JSON.stringify({ updated: data.updated, countries: data.countries, channels }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS },
  });
}

// Proxy: lets the TV play http:// streams and streams that block browser requests.
async function proxy(request, env, url) {
  const u = url.searchParams.get("u") || "";
  if (!/^https?:\/\//i.test(u) || url.searchParams.get("k") !== (await sign(env, u))) {
    return new Response("Forbidden", { status: 403 });
  }
  const upstream = await fetch(u, {
    headers: { "User-Agent": UA, ...(request.headers.get("Range") ? { Range: request.headers.get("Range") } : {}) },
    redirect: "follow",
  });
  const ct = (upstream.headers.get("content-type") || "").toLowerCase();
  const isPlaylist = /mpegurl|m3u/.test(ct) || /\.m3u8?(\?|$)/i.test(new URL(upstream.url).pathname);
  if (!isPlaylist) {
    const h = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(CORS)) h.set(k, v);
    h.delete("set-cookie");
    return new Response(upstream.body, { status: upstream.status, headers: h });
  }
  const base = upstream.url;
  let text = await upstream.text();
  // Repair broken master playlists (stray #EXTINF lines, missing BANDWIDTH)
  if (text.includes("#EXT-X-STREAM-INF")) {
    text = text.split(/\r?\n/).filter((l) => !l.startsWith("#EXTINF")).map((l) =>
      l.startsWith("#EXT-X-STREAM-INF") && !/BANDWIDTH=/.test(l) ? l.replace("#EXT-X-STREAM-INF:", "#EXT-X-STREAM-INF:BANDWIDTH=2500000,") : l
    ).join("\n");
  }
  const origin = url.origin;
  const lines = await Promise.all(text.split(/\r?\n/).map(async (line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith("#")) {
      const m = t.match(/URI="([^"]+)"/);
      if (!m) return line;
      const abs = new URL(m[1], base).href;
      return t.replace(m[0], `URI="${await proxyUrl(env, origin, abs)}"`);
    }
    return proxyUrl(env, origin, new URL(t, base).href);
  }));
  return new Response(lines.join("\n"), {
    status: upstream.status,
    headers: { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "no-store", ...CORS },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/icon.png") {
        const bin = Uint8Array.from(atob(ICON_PNG), (c) => c.charCodeAt(0));
        return new Response(bin, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
      }
      if (url.pathname === "/channels.json") return await channelsResponse(env, url.origin);
      if (url.pathname === "/p") return await proxy(request, env, url);
      if (url.pathname === "/manifest.json") {
        return new Response(JSON.stringify({
          name: "LizTV", short_name: "LizTV", display: "fullscreen", start_url: "/",
          background_color: "#07090f", theme_color: "#07090f",
          icons: [{ src: "/icon.png", sizes: "512x512", type: "image/png" }],
        }), { headers: { "Content-Type": "application/manifest+json" } });
      }
      return new Response(APP_HTML, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: 502, headers: { "Content-Type": "application/json", ...CORS } });
    }
  },
};

const APP_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LizTV</title><link rel="icon" href="/icon.png"><link rel="manifest" href="/manifest.json">
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#07090f;color:#eef1f7;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden;cursor:none}
#v{position:fixed;inset:0;width:100%;height:100%;background:#000;object-fit:contain}
#osd{position:fixed;left:48px;bottom:48px;display:flex;align-items:center;gap:22px;padding:18px 30px 18px 18px;background:rgba(10,12,20,.82);border-radius:18px;transition:opacity .4s;opacity:0}
#osd.show{opacity:1}
#osd .num{font-size:44px;font-weight:700;color:#8fb3ff;min-width:70px;text-align:center}
#osd img{width:84px;height:84px;object-fit:contain;border-radius:10px;background:#fff1}
#osd .nm{font-size:36px;font-weight:600}
#osd .sub{font-size:20px;color:#a6adbd;margin-top:4px}
#status{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:18px;font-size:30px;color:#c9cfdb;text-align:center;padding:40px;pointer-events:none}
#status .small{font-size:20px;color:#8a93a3}
.spin{width:56px;height:56px;border:6px solid #ffffff22;border-top-color:#8fb3ff;border-radius:50%;animation:sp 1s linear infinite}
@keyframes sp{to{transform:rotate(360deg)}}
#list{position:fixed;top:0;left:0;bottom:0;width:560px;background:linear-gradient(90deg,rgba(7,9,15,.97) 80%,rgba(7,9,15,.85));transform:translateX(-100%);transition:transform .25s;display:flex;flex-direction:column}
#list.open{transform:none}
#list header{padding:30px 32px 18px;display:flex;justify-content:space-between;align-items:baseline}
#list header b{font-size:34px;letter-spacing:.5px}
#list header span{font-size:18px;color:#8a93a3}
#items{flex:1;overflow:hidden;position:relative}
#inner{position:absolute;left:0;right:0;top:0;transition:top .15s}
.grp{padding:16px 32px 8px;font-size:18px;text-transform:uppercase;letter-spacing:2px;color:#8fb3ff}
.it{display:flex;align-items:center;gap:16px;height:72px;padding:0 24px;margin:0 12px;border-radius:14px;font-size:26px}
.it img{width:48px;height:48px;object-fit:contain;border-radius:8px;background:#fff1}
.it .n{width:52px;color:#8a93a3;font-size:22px;text-align:right}
.it .t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.it .d{width:12px;height:12px;border-radius:50%;background:#3ddc84}
.it .d.off{background:#666}
.it.sel{background:#2f6bff;color:#fff}
.it.sel .n{color:#dbe6ff}
.it.cur .t{font-weight:700}
#help{padding:14px 32px 24px;font-size:17px;color:#8a93a3;line-height:1.6}
#entry{position:fixed;top:40px;right:48px;font-size:64px;font-weight:700;color:#fff;background:rgba(10,12,20,.82);padding:10px 28px;border-radius:16px;display:none}
</style></head><body>
<video id="v" autoplay playsinline></video>
<div id="status"><div class="spin"></div><div>Loading channels...</div></div>
<div id="osd"><div class="num" id="on"></div><img id="ol" alt=""><div><div class="nm" id="onm"></div><div class="sub" id="osub"></div></div></div>
<div id="list"><header><b>LizTV</b><span id="upd"></span></header><div id="items"><div id="inner"></div></div>
<div id="help">Up/Down: browse &nbsp; Left/Right: jump country<br>OK: watch &nbsp; Back: close &nbsp; 0-9: channel number</div></div>
<div id="entry"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.15/hls.min.js"></script>
<script>
(function(){
  var skipCount=0, chans=[], cur=-1, sel=0, listOpen=false, hls=null, attempt=null, osdTimer=null, entry='', entryTimer=null;
  var v=document.getElementById('v'), statusEl=document.getElementById('status');
  var list=document.getElementById('list'), inner=document.getElementById('inner');
  var ROW=72, GRP=46;
  var nativeHls = !!v.canPlayType('application/vnd.apple.mpegurl');
  var useHlsJs = !!(window.Hls && window.Hls.isSupported());

  function store(k,val){ try{ if(val===undefined) return localStorage.getItem(k); localStorage.setItem(k,val);}catch(e){ return null; } }
  function show(msg, small, spin){
    statusEl.innerHTML=(spin?'<div class="spin"></div>':'')+'<div></div>'+(small?'<div class="small"></div>':'');
    statusEl.children[spin?1:0].textContent=msg;
    if(small) statusEl.lastChild.textContent=small;
    statusEl.style.display='flex';
  }
  function hide(){ statusEl.style.display='none'; }

  function osd(){
    var c=chans[cur]; if(!c) return;
    document.getElementById('on').textContent=cur+1;
    var img=document.getElementById('ol'); img.style.display=c.logo?'block':'none'; if(c.logo) img.src=c.logo;
    document.getElementById('onm').textContent=c.name;
    document.getElementById('osub').textContent=(c.countryName||c.country)+(c.group?' · '+c.group:'');
    var o=document.getElementById('osd'); o.className='show';
    clearTimeout(osdTimer); osdTimer=setTimeout(function(){o.className='';},4000);
  }

  function stopPlayer(){
    if(attempt&&attempt.timer) clearTimeout(attempt.timer);
    if(hls){ try{hls.destroy();}catch(e){} hls=null; }
    v.onplaying=null; v.onerror=null;
    v.removeAttribute('src'); try{v.load();}catch(e){}
  }

  // Try every stream of a channel: direct first, then through the proxy.
  function candidates(c){
    var out=[], httpsPage=location.protocol==='https:';
    c.streams.forEach(function(s){
      if(!(httpsPage && /^http:/i.test(s.url))) out.push(s.url);
      out.push(s.proxy);
    });
    return out;
  }

  function start(){
    var p=v.play();
    if(p&&p.catch) p.catch(function(){ v.muted=true; var q=v.play(); if(q&&q.catch) q.catch(function(){}); });
  }

  function play(i, zapDir){
    if(!chans.length) return;
    if(zapDir && ++skipCount>chans.length){ skipCount=0; zapDir=0; }
    if(!zapDir) skipCount=0;
    i=(i+chans.length)%chans.length;
    cur=i; store('liztv_last', String(i));
    stopPlayer(); osd(); renderList();
    var c=chans[i], urls=candidates(c), my={};
    attempt=my;
    show('Tuning '+c.name+'...', null, true);
    next(0);
    function next(k){
      if(attempt!==my) return;
      if(k>=urls.length){
        stopPlayer();
        if(zapDir){ show(c.name+' is not available right now', 'Skipping to the next channel...'); my.timer=setTimeout(function(){ if(attempt===my) play(cur+zapDir, zapDir); },2500); }
        else show(c.name+' is not available right now', 'Press Up/Down for another channel');
        return;
      }
      if(hls){ try{hls.destroy();}catch(e){} hls=null; }
      var url=urls[k], failed=false;
      function fail(){ if(failed||attempt!==my) return; failed=true; clearTimeout(my.timer); next(k+1); }
      my.timer=setTimeout(fail, 15000);
      v.onplaying=function(){ if(attempt===my){ clearTimeout(my.timer); skipCount=0; hide(); } };
      v.ontimeupdate=function(){ if(attempt===my && v.currentTime>0 && !v.paused){ clearTimeout(my.timer); skipCount=0; hide(); } };
      v.onerror=fail;
      if(useHlsJs){
        hls=new window.Hls({manifestLoadingTimeOut:10000,fragLoadingTimeOut:15000,liveSyncDurationCount:3});
        hls.on(window.Hls.Events.ERROR,function(ev,d){ if(d&&d.fatal) fail(); });
        hls.on(window.Hls.Events.MANIFEST_PARSED,function(){ start(); });
        hls.loadSource(url); hls.attachMedia(v);
      } else if(nativeHls){
        v.src=url; start();
      } else { fail(); }
    }
  }

  // Only draws the rows that fit on screen, so long lists stay fast on the TV.
  var layoutY=[], totalH=0;
  function computeLayout(){
    layoutY=[]; var y=0, last=null;
    chans.forEach(function(c){ if(c.country!==last){ last=c.country; y+=GRP; } layoutY.push(y); y+=ROW; });
    totalH=y;
  }
  function renderList(){
    if(!listOpen) return;
    if(layoutY.length!==chans.length) computeLayout();
    var h=document.getElementById('items').clientHeight||800;
    var sy=layoutY[sel]||0;
    var top=Math.max(0, Math.min(sy-h/2+ROW/2, totalH-h));
    var first=0; while(first<chans.length-1 && layoutY[first]+ROW<top) first++;
    while(first>0 && chans[first-1].country===chans[first].country && layoutY[first]-top>0) first--;
    var html='', i=first;
    if(i>0 && chans[i-1].country===chans[i].country){ html+='<div style="position:absolute;left:0;right:0;top:'+(layoutY[i]-GRP-top)+'px" class="grp">'+esc(chans[i].countryName||chans[i].country)+'</div>'; }
    for(; i<chans.length && layoutY[i]<top+h+ROW; i++){
      var c=chans[i];
      if(i===0||chans[i-1].country!==c.country){ html+='<div style="position:absolute;left:0;right:0;top:'+(layoutY[i]-GRP-top)+'px" class="grp">'+esc(c.countryName||c.country)+'</div>'; }
      html+='<div style="position:absolute;left:0;right:0;top:'+(layoutY[i]-top)+'px" class="it'+(i===sel?' sel':'')+(i===cur?' cur':'')+'"><div class="n">'+(i+1)+'</div>'+(c.logo?'<img src="'+esc(c.logo)+'" alt="">':'<img alt="">')+'<div class="t">'+esc(c.name)+'</div><div class="d'+(c.live?'':' off')+'"></div></div>';
    }
    inner.innerHTML=html; inner.style.top='0px';
  }
  function esc(s){ return String(s).replace(/[&<>"]/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch];}); }

  function openList(){ listOpen=true; sel=cur<0?0:cur; list.className='open'; renderList(); }
  function closeList(){ listOpen=false; list.className=''; }
  function jumpCountry(dir){
    var c=chans[sel].country, i=sel;
    if(dir>0){ while(i<chans.length-1 && chans[i].country===c) i++; }
    else { while(i>0 && chans[i-1].country===c) i--; if(i===sel){ i--; if(i<0) i=0; var c2=chans[i].country; while(i>0&&chans[i-1].country===c2) i--; } }
    sel=i; renderList();
  }

  function digit(d){
    entry+=d; var e=document.getElementById('entry'); e.textContent=entry; e.style.display='block';
    clearTimeout(entryTimer);
    entryTimer=setTimeout(function(){ var n=parseInt(entry,10)-1; entry=''; e.style.display='none'; if(n>=0&&n<chans.length){ closeList(); play(n);} },1500);
  }

  document.addEventListener('keydown',function(e){
    if(v.muted){ v.muted=false; }
    var k=e.keyCode, handled=true;
    if(k>=48&&k<=57){ digit(String(k-48)); }
    else if(listOpen){
      if(k===38){ sel=Math.max(0,sel-1); renderList(); }
      else if(k===33||k===427){ sel=Math.max(0,sel-10); renderList(); }
      else if(k===34||k===428){ sel=Math.min(chans.length-1,sel+10); renderList(); }
      else if(k===40){ sel=Math.min(chans.length-1,sel+1); renderList(); }
      else if(k===37){ jumpCountry(-1); }
      else if(k===39){ jumpCountry(1); }
      else if(k===13){ closeList(); play(sel); }
      else if(k===8||k===27||k===461||k===10009){ closeList(); }
      else handled=false;
    } else {
      if(k===38||k===33||k===427){ play(cur+1, 1); }
      else if(k===40||k===34||k===428){ play(cur-1, -1); }
      else if(k===13||k===37||k===39){ openList(); }
      else if(k===73||k===457){ osd(); }
      else handled=false;
    }
    if(handled) e.preventDefault();
  });

  function load(first){
    var x=new XMLHttpRequest();
    x.open('GET','/channels.json',true);
    x.onload=function(){
      var d={}; try{d=JSON.parse(x.responseText);}catch(err){}
      if(!d.channels||!d.channels.length){ if(first) show('Could not load channels', 'Retrying in 20 seconds...'); setTimeout(function(){load(first);},20000); return; }
      var names={}; (d.countries||[]).forEach(function(c){names[c.code]=c.name;});
      var keepName=chans[cur]&&chans[cur].name;
      chans=d.channels.map(function(c){ c.countryName=names[c.country]||c.country; return c; }); layoutY=[];
      if(d.updated) document.getElementById('upd').textContent='Updated '+new Date(d.updated).toLocaleString();
      if(first){
        var last=parseInt(store('liztv_last')||'0',10); play(isNaN(last)?0:last);
      } else if(keepName){
        for(var i=0;i<chans.length;i++) if(chans[i].name===keepName){ cur=i; break; }
        renderList();
      }
    };
    x.onerror=function(){ if(first) show('No internet connection', 'Retrying...'); setTimeout(function(){load(first);},20000); };
    x.send();
  }
  load(true);
  setInterval(function(){ load(false); }, 60*60*1000);
})();
</script></body></html>`;
