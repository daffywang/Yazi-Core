const {records,art,online,digest,visitor}=JSON.parse(document.querySelector('#life-data').textContent)
art.forEach((uri,i)=>{art[i]=URL.createObjectURL(new Blob([Uint8Array.from(atob(uri.split(",")[1]),c=>c.charCodeAt(0))],{type:"image/png"}))})
const myName=visitor||'蛤蟆子'
const rows=records.map(r=>({id:r.memory_id,type:r.memory_type,title:r.title,event:r.event,people:r.participants,terms:r.keywords,source:r.source,evidence:r.source_evidence,spoken:r.spoken,cues:r.cues,time:r.relative_time,location:r.location,incident:r.incident_id,links:r.related_memory_ids}))
const scenes=episodes(rows),stats=lifeStats(rows)
const $=s=>document.querySelector(s),main=$('#main'),modal=$('#modal')
const html=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const byId=id=>rows.find(r=>r.id===id)
let page='home',who=0,topic='全部',query='',show=0,spin=0,focus='',waiting=false,serial=0
const lines=[]
const favoriteKey='yazi-pins-'+digest
let favorites=new Set()
try{favorites=new Set(JSON.parse(localStorage.getItem(favoriteKey)||'[]').filter(k=>byId(k)))}catch{}
const tabs=[['home','小屋'],['book','回忆相册'],['group','我们仨'],['chat','聊天']]
const statusText=online?'本机私享':'私人相册'
const hour=new Date().getHours()
const greeting=hour<5?'夜深了':hour<11?'早上好':hour<14?'中午好':hour<18?'下午好':'晚上好'
const secret=online?sessionStorage.getItem('yazi-session'):''
const api=(path,data)=>fetch(path,{method:'POST',headers:{'X-Yazi-Session':secret},body:JSON.stringify(data)})
let toastTimer
function toast(s){
  $('#toast').textContent=s
  $('#toast').classList.add('on')
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('on'),2200)
}
const lead=title=>`<div class="heading"><h1>${title}</h1></div>`
const link=(r)=>`<button class="note" data-id="${r.id}">${head(Math.max(0,people.indexOf(r.people[0])))}<span><small>${labels[r.type]} · ${html(r.title)}</small>${html(r.event)}</span>${icon('next')}</button>`
function fav(r){
 return `<button class="fav ${favorites.has(r.id)?'saved':''}" data-fav="${r.id}" aria-label="收藏${html(r.title)}" aria-pressed="${favorites.has(r.id)}">${icon('heart')}</button>`
}
function card(r){
 return `<article class="card"><button class="sheet" data-id="${r.id}">${landscape(r)}<div class="cap"><span class="meta">${icon('pin',14)}${html(r.location||r.time||'相册')}<i></i>${labels[r.type]}</span><h3>${html(r.title)}</h3></div></button>${fav(r)}</article>`
}
function featured(){
 const queue=[]
 for(const key of ['迪士尼','捉迷藏','新加坡']){const r=scenes.find(s=>s.title.includes(key)||s.location.includes(key));if(r&&!queue.includes(r))queue.push(r)}
 const all=queue.concat(scenes.filter(r=>!queue.includes(r)))
 return repeat(Math.min(all.length,3),i=>card(all[(spin+i)%all.length]))
}
function trio(){
 return `<div class="trio">${people.map((p,i)=>`<button data-who="${i}" class="pal ${page==='group'&&who===i?'selected':''}">${head(i)}<div><b>${p}</b><small>${scenes.filter(r=>r.people.includes(p)).length} 段回忆</small></div>${icon('next',17)}</button>`).join('')}</div>`
}
function home(){
 const today=new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})
 main.innerHTML=`<section class="hero"><div class="view">${horizon()}</div><div class="fade"></div>${pals()}
 <div class="copy"><div class="today">${icon('sun',17)} ${today}</div>
 <h1>Nie～ ${html(myName)}<span>！</span></h1>
 <p>${greeting}，今天想和我聊点什么呀？</p>
 <div class="ctas"><button class="primary" data-page="chat">${icon('chat')} 和鸭仔聊聊</button><button class="soft" data-do="random">${icon('shuffle',17)} 随便翻翻</button></div></div></section>
 <div class="sectionHead"><h2>我们的回忆 <small>${stats.scenes} 段</small></h2><div><button data-do="refresh" class="minor">${icon('shuffle',16)} 换一组</button><button data-page="book" class="minor">全部回忆 ${icon('next',16)}</button></div></div>
 <div class="grid" id="featured">${featured()||'<p>还没有已确认的经历。</p>'}</div>
 <div class="sectionHead"><h2>我们仨</h2><button class="minor" data-page="group">认识大家 ${icon('next',16)}</button></div>${trio()}
 <footer>鸭仔小屋 &nbsp; · &nbsp; v4.2 &nbsp; · &nbsp; ${online?'本机空间':'离线珍藏版'}</footer>`
}
function library(){
 main.innerHTML=`<section class="library">${lead('回忆相册')}<p class="sub">${stats.total} 条确认记录 · ${stats.scenes} 段经历与故事</p>
 <label class="search">${icon('search')}<input type="search" id="query" aria-label="搜索相册" placeholder="搜索地点、人物或一件小事" value="${html(query)}"></label>
 <div class="filter">${['全部','亲历','定稿故事','角色设定','关系','偏好','小默契','收藏'].map(t=>`<button data-filter="${t}" class="${topic===t?'active':''}">${t==='收藏'?icon('heart',15):''}${t}</button>`).join('')}</div>
 <div id="results"></div></section>`
 $('#query').oninput=e=>{query=e.target.value;show=0;results()}
 results()
}
function results(){
 const all=findLife(rows,query.trim(),true).filter(r=>topic==='全部'||topic===labels[r.type]||topic==='收藏'&&favorites.has(r.id))
 const list=!query.trim()&&topic==='全部'?episodes(all).concat(all.filter(r=>!isScene(r))):all
 const part=list.slice(0,12+show)
 const scenes=part.filter(isScene),rest=part.filter(r=>!isScene(r))
 $('#results').innerHTML=list.length?`<div class="grid">${scenes.map(card).join('')}</div><div class="notes">${rest.map(link).join('')}</div>${list.length>part.length?`<button class="more soft" data-do="more">再看一些 · 还剩 ${list.length-part.length} 条 ${icon('next',16)}</button>`:''}`:`<div class="empty">${head(0)}<h3>${topic==='收藏'?'点一下爱心，就能把回忆放在这里。':'还没找到，换个关键词试试？'}</h3><button data-do="reset" class="soft">查看全部</button></div>`
}
function profiles(){
 const me=people[who],details=rows.filter(r=>r.people.includes(me)&&['CHARACTER_FACT','PREFERENCE','RELATIONSHIP'].includes(r.type))
 main.innerHTML=`${lead('我们仨')}${trio()}<section class="profile"><div class="portrait port${who}">${sprite(who)}<h2>${me}</h2></div>
 <div class="facts"><h2>关于${me}</h2>${details.map(r=>`<button data-id="${r.id}"><b>${html(r.title.split(' · ')[0])}</b><span>${html(r.event)}</span>${icon('next',15)}</button>`).join('')}</div></section>
 <div class="sectionHead"><h2>有${me}的回忆</h2><button data-search="${me}" class="minor">查看全部 ${icon('next',16)}</button></div><div class="grid">${scenes.filter(r=>r.people.includes(me)).slice(0,3).map(card).join('')}</div>`
}
function popup(body){
 modal.innerHTML=`<button class="x" aria-label="关闭" data-do="close">${icon('close')}</button>${body}`
 if(!modal.open)modal.showModal()
 modal.scrollTop=0
}
function details(id){
 const r=byId(id)
 if(!r)return
 const parts=r.incident?rows.filter(x=>x.incident===r.incident&&x.id!==id):[]
 const refs=r.links.map(byId).filter(s=>s&&s!==r&&!parts.includes(s)).slice(0,4)
 popup(`${isScene(r)?landscape(r):'<div class="mini">'+head(Math.max(0,people.indexOf(r.people[0])))+'</div>'}<div class="inside">
 <div class="line"><span class="meta">${[labels[r.type],r.location,r.time].filter(Boolean).map(html).join(' · ')}</span>${fav(r)}</div>
 <h2>${html(r.title)}</h2><p>${html(r.event)}</p><div class="tags">${r.people.map(p=>`<button data-search="${html(p)}">${html(p)}</button>`).join('')}</div>
 <div class="source">来源 · ${html(r.source)}</div><button class="primary" data-talk="${r.id}">${icon('chat')} 和鸭仔聊这件事</button>
 ${online&&!visitor&&isScene(r)?'<button class="soft" data-share="'+r.id+'">群聊回忆权限</button>':''}
 ${parts.length?'<h3>同一事件的其他片段</h3>'+parts.map(link).join(''):''}
 ${refs.length?'<h3>还记得吗</h3>'+refs.map(link).join(''):''}</div>`)
}
function chats(){
 main.innerHTML=`<div class="conversation"><div class="chatTop">${head(0)}<div><b>鸭仔</b><small>${online?'本机对话 · 与本人 QQ 共享记忆':'离线对话 · 只读相册问答'}</small></div><button class="minor" title="清空本页对话" aria-label="清空本页对话" data-do="empty">${icon('trash')}</button></div>
 <div id="log" role="log" aria-live="polite"></div><div class="compose"><div class="chips">${suggestions().map(r=>`<button data-talk="${r.id}">${html(r.title)}</button>`).join('')}<button data-do="randomChat">换个故事</button></div>
 <form><textarea maxlength="500" rows="1" aria-label="和鸭仔讲话" placeholder="${online?'想说什么都可以…':'问问相册里的故事…'}"></textarea><button class="primary" title="发送" aria-label="发送">${icon('send',21)}</button></form>
 <small>${online?'聊天记录仅在本页。部分偏好和经历会按本人 QQ 的自动记忆设置保存。':'对话仅留在当前页面，清空聊天不会删除相册。'}</small></div></div>`
 main.querySelector('form').onsubmit=e=>{e.preventDefault();const t=main.querySelector('textarea');if(!t.value.trim()||waiting)return;const s=t.value.trim();t.value='';ask(s);t.focus()}
 main.querySelector('textarea').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();e.currentTarget.form.requestSubmit()}}
 log()
}
function suggestions(){return ['眼睛','圣诞','迪士尼'].map(key=>scenes.find(r=>r.title.includes(key))).filter(Boolean)}
function log(){
 if(page!=='chat')return
 const l=$('#log')
 l.innerHTML=`<div class="msg">${head(0)}<p>Nie～我在呀！${online?'今天想聊什么？':'挑一段回忆，或者问问我还记得什么吧。'}</p></div>`+
 lines.map(t=>`<div class="msg me"><p>${html(t.question)}</p>${head(2)}</div><div class="msg">${head(0)}<div><p>${html(t.reply||'让我想一想…')}</p>${t.id&&byId(t.id)?`<button class="citation" data-id="${t.id}">${icon('book',14)} ${html(byId(t.id).title)} ${icon('next',13)}</button>`:''}</div></div>`).join('')
 l.scrollTop=l.scrollHeight
 main.querySelector('form button').disabled=waiting
}
async function ask(question,picked){
 if(waiting)return toast('等我说完这句呀')
 const call=++serial,turn={question,reply:''}
 const history=lines.slice(-4)
 lines.push(turn);waiting=true;log()
 const q=question.trim().replace(/[。？！?!～~]/g,'')
 let match=picked?{id:picked.id,text:voiceLine(picked)}:recallLife(rows,question,focus)
 const known=/^(?:你好|嗨|在吗|在不在|鸭仔你好|你好鸭仔|鸭仔|早安|晚安|nie)$/i.test(q)
 if(known)turn.reply=q==='晚安'?'晚安，'+myName+'。明天再聊呀，Nie～':'我在呀，'+myName+'。今天过得怎么样？'
 else if(!online&&/^(我是谁|你知道我是谁吗|你认识我吗|你记得我是谁吗)$/.test(q))turn.reply='这本相册是给蛤蟆子的呀。你是我从小一起长大的好朋友。'
 else if(/^(你是谁|你叫什么|你叫什么名字)$/.test(q))turn.reply='我叫鸭仔，蛤蟆子是我的发小，师傅猫也是我的好朋友。'
 else if(online&&!picked){
   match=undefined
   try{
     const r=await api('/chat',{question,history})
     if(call!==serial)return
     if(r.status===403)return expire()
     if(r.ok)turn.reply=(await r.json()).reply
     else if(r.status===429)turn.reply='本机还在回答上一条，稍后再试试。'
     else turn.reply='本地模型暂时没有回应。你可以先从相册里挑件事和我聊。'
   }catch{turn.reply='和本机断开了，重新打开小屋试试。'}
 }else if(!match){
   const candidates=findLife(rows,question,true)
   if(candidates[0]&&q.length>1)match={id:candidates[0].id,text:voiceLine(candidates[0])}
   else turn.reply='这句话我在离线相册里还没找到。可以试试地点、人名，或点下面的故事。打开 Mac 本机版还可以自由聊天。'
 }
 if(call!==serial)return
 focus=match?.id||''
 if(match){turn.id=match.id;turn.reply=match.text}
 waiting=false;log()
}
function go(to){
 modal.close()
 if(to==='book'&&page!=='book'){topic='全部';query='';show=0}
 page=to;window.scrollTo(0,0)
 main.className='wrap '+page
 $('#nav').innerHTML=tabs.map(([id,title])=>`<button data-page="${id}" ${id===page?'aria-current="page"':''}>${icon(id)}${title}</button>`).join('')
 ;({home,book:library,group:profiles,chat:chats})[page]()
}
const selectRandom=()=>scenes[Math.floor(Math.random()*scenes.length)]
function expire(){
 serial++;modal.close();document.body.innerHTML='<div class="empty">已断开本机私有相册，请重新从终端打开。</div>'
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return
 const d=b.dataset
 if(d.share){
   const id=d.share
   b.disabled=true
   ;(async()=>{
     const get=async allow=>{
       const res=await api('/share',{id,allow})
       if(!res.ok)throw Error()
       return (await res.json()).allowed
     }
     const current=await get()
     if(!confirm(current?'这段已允许群聊回忆。要收回权限吗？已发出的消息无法撤回。':'目前仅自己可见。允许鸭仔在已绑定的群里和已关联群友的私聊中讲这段经历吗？群里的所有人都能看到回复。'))return
     const allowed=await get(!current)
     b.textContent=allowed?'群聊可回忆 · 点击调整':'仅自己可见 · 点击调整'
     toast('已更新本机权限。已开启的备用服务需等同步成功后生效。')
   })().catch(()=>toast('权限更新失败，请重新打开小屋检查。')).finally(()=>{b.disabled=false})
   return
 }
 if(d.page)return go(d.page)
 if(d.id)return details(d.id)
 if(d.who!==undefined){who=Number(d.who);return go('group')}
 if(d.talk){const r=byId(d.talk);go('chat');return ask('讲讲「'+r.title+'」吧。',r)}
 if(d.search!==undefined){go('book');query=d.search;topic='全部';show=0;return library()}
 if(d.filter){if(page!=='book'||modal.open)go('book');topic=d.filter;show=0;return library()}
 if(d.fav){
   const id=d.fav
   if(favorites.has(id))favorites.delete(id);else favorites.add(id)
   try{localStorage.setItem(favoriteKey,JSON.stringify([...favorites]))}catch{toast('仅在本次打开期间保留收藏')}
   document.querySelectorAll('[data-fav="'+id+'"]').forEach(el=>{el.classList.toggle('saved',favorites.has(id));el.setAttribute('aria-pressed',String(favorites.has(id)))})
   if(page==='book'&&topic==='收藏')results()
   return
 }
 switch(d.do){
  case 'close':return modal.close()
  case 'refresh':spin=(spin+3)%Math.max(scenes.length,1);$('#featured').innerHTML=featured();break
  case 'random':if(scenes.length)details(selectRandom().id);else toast('还没有可见的相册故事，先来聊聊吧。');break
  case 'randomChat':if(scenes.length)ask('讲一件以前的事吧。',selectRandom());else toast('还没有可见的相册故事。');break
  case 'search':go('book');$('#query').focus();break
  case 'reset':topic='全部';query='';show=0;library();break
  case 'more':show+=12;results();break
  case 'empty':popup('<div class="inside"><h2>清空这次对话？</h2><p>回忆相册和收藏都会保留。</p><button class="primary" data-do="confirm">清空本页聊天</button></div>');break
  case 'confirm':serial++;lines.length=0;focus='';waiting=false;modal.close();log();break
  case 'privacy':popup(`<div class="inside privacy">${head(0)}<h2>鸭仔小屋 v4.2</h2><p>${online?'本机版与本人 QQ 共享自动记忆，开启备份会将加密相册同步到 Cloudflare。启用云端接管后，备用服务可检索精简副本。单条经历可授权群聊回忆，群内回复所有成员可见。':'离线版不连接网络。这个文件含有私人相册全文，请妥善保存，别把它发到公开网站。'}</p><p>相册有 ${stats.total} 条确认记录。${stats.real} 条亲历和 ${stats.canon} 条定稿故事合并同一事件后，共有 ${stats.scenes} 段。插画用于标记场景，并非留存的原始照片。</p><p>当前页面不保存聊天记录。收藏在此浏览器中仅保存条目编号。</p><button class="soft" data-filter="收藏" data-do="pins">我的收藏 · ${favorites.size}</button></div>`);break
 }
})
modal.addEventListener('click',e=>{if(e.target===modal&&e.clientX<modal.getBoundingClientRect().left||e.target===modal&&e.clientX>modal.getBoundingClientRect().right)modal.close()})
$('#logo').innerHTML=head(0)
$('#glass').innerHTML=icon('search',21)
$('#status').innerHTML=icon('lock',16)+statusText
go('home')
if(online)setInterval(async()=>{try{const r=await api('/check',{});if(!r.ok)expire()}catch{expire()}},15000)
