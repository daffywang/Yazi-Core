// Vector scenery is illustrative. Character views come from the owner's sheets.
const people=['鸭仔','师傅猫','蛤蟆子']
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('')
const paths={
 home:'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
 book:'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
 chat:'M21.5 11.5a9.5 8.5 0 0 1-13.8 7.58L2 21l1.7-5.36A9.5 8.5 0 1 1 21.5 11.5Z M8 11h.01 M12 11h.01M16 11h.01',
 group:'M14 20v-1a5.5 4 0 0 0-11 0v1 M12 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 5a3.5 3.5 0 0 1 0 7M17 15q4 0 4 5',
 lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
 arrow:'M4 12h16m-6-6 6 6-6 6',next:'m9 5 7 7-7 7',prev:'m15 5-7 7 7 7',
 pin:'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0 M14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 close:'M6 6l12 12M18 6 6 18',heart:'M12 21S2 15 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 7-10 13-10 13Z',
 shuffle:'M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2q2 0 4-3 M15 7q1-1 3-1h3m-3-3 3 3-3 3',
 send:'M12 20V4m-7 7 7-7 7 7',trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
 sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
 star:'m12 2 2.9 6.5 7.1.8-5.3 4.9 1.4 7-6.1-3.5-6.1 3.5 1.4-7L2 9.3l7.1-.8Z'
}
const icon=(id,size=19)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[id]}"/></svg>`
function sprite(i){
  if(art[i])return `<img draggable="false" alt="${people[i]}" src="${art[i]}">`
  return `<svg viewBox="0 0 100 144"><ellipse cx="50" cy="102" rx="30" ry="39" fill="${['#25262b','#fcaaa5','#b6cd42'][i]}"/><circle cx="50" cy="53" r="44" fill="${['#26262b','#ffe0be','#cbeb61'][i]}"/><path d="M26 25Q18-4 50 13Q81-4 74 25" fill="${['#26262b','#ffe0be','#cbeb61'][i]}"/>${repeat(2,k=>`<ellipse cx="${34+32*k}" cy="42" rx="8" ry="15" fill="white"/><circle cx="${34+32*k}" cy="48" r="5"/>`)}${i?'<path d="M30 63 Q50 82 70 63" stroke="#352515" stroke-width="4" fill="none"/>':'<ellipse cx="50" cy="70" rx="40" ry="17" fill="#ffae22"/>'}</svg>`
}
const head=(i=0)=>`<span class="face f${i}">${sprite(i)}</span>`
function pals(indices=[2,0,1]){
  return `<div class="pals count${indices.length}">${indices.map(i=>`<div class="doll p${i}">${sprite(i)}</div>`).join('')}</div>`
}
const scene=(body,box='0 0 500 260',aspect='xMidYMid slice')=>`<svg aria-hidden="true" class="scene" viewBox="${box}" preserveAspectRatio="${aspect}">${body}</svg>`
function cloud(x,y,k){
 return `<g transform="translate(${x} ${y}) scale(${k})" fill="#fffef5" opacity=".91"><path d="M0 31C0 15 17 15 23 18C29 -10 68-3 70 17C88 12 96 20 98 27Q119 25 124 33L7 35Q0 35 0 31"/></g>`
}
const tree=(x,y,k,c)=>`<g transform="translate(${x} ${y}) scale(${k})"><path d="M0 0v-19" stroke="#926e43" stroke-width="4"/><path d="M0-80Q-8-77-18-36Q-27-8 0-9Q25-8 18-36Q8-77 0-80" fill="${c}"/></g>`
const blooms=(count,max,y)=>repeat(count,i=>{
 const x=(113*i+10)%max,cy=y+(i*47)%39,k=(i%4+2)*.18
 return `<g transform="translate(${x} ${cy}) scale(${k})"><path d="M0 10l5-6M0 16Q1 8-2 0" stroke="#76a653" stroke-width="2"/><g fill="${i%3?'#fffdf3':'#ffd76b'}">${repeat(5,j=>`<ellipse transform="rotate(${j*72})" cy="-4" rx="2.7" ry="4"/>`)}</g><circle r="2.4" fill="#efa33d"/></g>`
})
function horizon(){
 return scene(`${cloud(370,40,.76)}${cloud(880,32,1.05)}${cloud(1080,98,.67)}
 <path d="M420 180q28-6 52-30 q35-18 49-3l42 21 97-82 150 89 166-29 54 16 87-36 83 9v109H420" fill="#a2c9ce"/>
 <path d="M0 199Q200 151 402 193Q509 210 592 163L674 100Q705 60 743 113L881 191Q1011 130 1200 186V238H0" fill="#89b6c3"/>
 <path d="M569 192L674 100Q705 60 743 113L797 143 753 134 735 138 717 115 680 143 681 128 655 146 644 138Z" fill="#fff9e6"/>
 <path d="M0 171Q100 131 260 180Q367 211 505 182Q547 174 605 199L930 201Q1079 180 1200 145V221H0Z" fill="#68a992"/>
 <path d="M0 204H1200V325H0" fill="#8fcecf"/>
 ${repeat(88,i=>`<rect x="${(i*131)%1200}" y="${207+i*17%69}" width="${i%4*13+9}" height="2.2" rx="2" fill="#ffeebe" opacity=".48"/>`)}
 <g transform="translate(513 194)"><path d="M0 37h43l-9 7H7Z" fill="#b27445"/><path d="M20 0v34H1Z M23 8v26h16Z" fill="#fff8e6"/></g>
 <g stroke="#51808c" stroke-width="2.4" fill="none" stroke-linecap="round"><path d="M531 78q8-4 14 3 3-10 13-11M558 50q8-4 14 3 3-10 13-11M501 55q6-3 10 2 2-7 9-7"/></g>
 <path d="M0 280Q241 240 424 276Q708 309 1200 222V354H0" fill="#acc868"/>
 ${repeat(12,i=>tree(1046+(i*59%165),262-i%4*9,.6+(i%5)*.19,['#559472','#83af66','#438268'][i%3]))}
 <path d="M0 304Q207 268 392 302Q564 335 800 287Q1098 243 1200 263V355H0" fill="#92ba5d"/>
 <path d="M0 331Q302 293 452 322Q540 355 813 308Q1135 286 1200 321V355H0" fill="#bdd668"/>
 ${blooms(96,1200,302)}`,'0 0 1200 350','none')
}
const stars=n=>repeat(n,i=>`<circle cx="${i*137%500}" cy="${i*i*19%220}" r="${i%4===0?2.5:1.3}" fill="#fff7ca" opacity=".9"/>`)
function backdrop(mode){
 if(mode===1)return scene(`${stars(65)}
 <path d="M0 227Q71 199 242 227Q365 251 500 210V271H0" fill="#f8eddf"/>
 ${[[-17,231,1.13],[440,235,1],[100,224,.76]].map(([x,y,s])=>`<g transform="translate(${x} ${y}) scale(${s})"><path d="M0-202L-54-117H-32L-74-58H-47L-96 0H96L48-58H77L35-117H56Z" fill="#2c6e59"/><path d="M-40-132Q-23-105 40-138M-52-80Q18-54 57-88M-72-24Q-10-3 68-31" fill="none" stroke="#ffce78" stroke-width="3"/>${repeat(19,i=>`<circle cx="${(i*61%104-52)*(i/24+.4)}" cy="${-165+8*i}" r="5" fill="${['#df6754','#fff4ab','#faaf4b','#fff'][i%4]}"/>`)}<path d="M0-222l6 12 14 1-11 10 3 13-12-7-13 7 2-13-9-10 14-1Z" fill="#ffce63"/></g>`).join('')}
 <path d="M0 10Q250 98 500 8" fill="none" stroke="#aa7e49" stroke-width="2"/>${repeat(13,i=>`<circle cx="${i*41+5}" cy="${14+i*(12-i)*1.2}" r="5" fill="#ffe890" style="filter:drop-shadow(0 0 6px gold)"/>`)}`)
 if(mode===2)return scene(`<circle cx="337" cy="105" r="51" fill="#fff0b7"/>${cloud(42,45,.65)}
 ${repeat(24,i=>`<rect x="${22*i}" y="${122+i*17%60}" width="25" height="95" fill="${['#c9918d','#a07e8e','#db9c96'][i%3]}"/>`)}
 <g fill="#77647e">${repeat(3,i=>`<path d="M${300+55*i} 202l4-115h32l7 115Z"/>`)}<path d="M282 77Q373 80 463 62L438 83 298 97Z"/></g>
 <path d="M0 188H500V260H0" fill="#cf9291"/>${repeat(30,i=>`<path d="M${i*113%480} ${194+i*17%63}h37" stroke="#ffcf9a" stroke-width="2.5"/>`)}`)
 if(mode===3)return scene(`${cloud(80,64,.64)}${cloud(300,35,1)}
 ${repeat(22,i=>tree(i*24,246,i%3*.38+1,['#599675','#9ebd71','#8caf68'][i%3]))}
 <path d="M0 216Q200 184 500 221V260H0" fill="#b3cf70"/>${blooms(47,500,215)}`)
 return scene(`${cloud(22,53,.68)}${cloud(340,40,.87)}<circle cx="270" cy="94" r="63" fill="#fff0c6"/>
 <path d="M0 174Q92 132 210 183Q395 115 500 169V260H0" fill="#7fb897"/>
 <rect x="150" width="200" y="146" height="87" fill="#ffd8b3"/>
 ${[148,186,250,313,351].map((x,i)=>`<g transform="translate(${x} ${[100,85,40,79,105][i]})"><path d="M-14 45V144H14V45" fill="${i%2?'#ffd4bb':'#fff0d9'}"/><path d="M-22 51L0-8 22 51Z" fill="#5983ad"/><path d="M0-5v-22l23 7L1-14" fill="#e99083" stroke="#bf7d64"/><rect x="-4" y="65" width="8" height="18" rx="4" fill="#b27774"/></g>`).join('')}
 <path d="M0 224Q81 192 232 215T500 216V260H0" fill="#97bd72"/>${blooms(32,500,217)}`)
}
function landscape(r){
 const s=r.location+r.title+r.event
 const mode=/圣诞|平安夜|礼物|花圈/.test(s)?1:/新加坡|威斯汀/.test(s)?2:/迪士尼|城堡/.test(s)?0:3
 const group=people.map((p,i)=>r.people.includes(p)?i:-1).filter(i=>i>=0)
 const index=group.length===3?[2,0,1]:group.length?group:[0]
 return `<div class="land m${mode}">${backdrop(mode)}${pals(index)}</div>`
}
