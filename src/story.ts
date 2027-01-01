import { eventFacts } from './episode.ts'
import { tellStory } from './memory-voice.ts'
import type {DatabaseSync} from 'node:sqlite'
import type {Link} from './linked-memory.ts'

type Scope=[number,string]
export type Story={id:number,at:number,body:string,fromRoom:boolean}
export type Part={story:Story,anchor:number,direction:'forward'|'backward'|'detail'|'choose'|'after',related:boolean}

export function initStory(db:DatabaseSync){
  // A short-lived pointer, never a copy of a quote. Deletions invalidate it.
  db.exec(`CREATE TABLE IF NOT EXISTS story_cursor(
    grant_id INTEGER NOT NULL,member TEXT NOT NULL,at INTEGER NOT NULL,
    anchor INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
    last INTEGER NOT NULL REFERENCES friend_notes(id) ON DELETE CASCADE,
    direction TEXT NOT NULL,related INTEGER NOT NULL,PRIMARY KEY(grant_id,member),
    FOREIGN KEY(grant_id,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS story_unlink BEFORE DELETE ON linked_dm BEGIN
    DELETE FROM story_cursor WHERE grant_id=OLD.dm AND member=OLD.sender;
  END;
  CREATE TRIGGER IF NOT EXISTS story_pause AFTER UPDATE OF paused ON friends WHEN NEW.paused=1 BEGIN
    DELETE FROM story_cursor WHERE (grant_id=NEW.grant_id AND member=NEW.member)
      OR anchor IN (SELECT id FROM friend_notes WHERE grant_id=NEW.grant_id AND member=NEW.member)
      OR last IN (SELECT id FROM friend_notes WHERE grant_id=NEW.grant_id AND member=NEW.member);
  END;`)
}
export function forgetStory(db:DatabaseSync,scope:Scope){
  db.prepare('DELETE FROM story_cursor WHERE grant_id=? AND member=?').run(...scope)
}
export function shown(db:DatabaseSync,scope:Scope,now:number,part:Part){
  db.prepare('DELETE FROM story_cursor WHERE at<?').run(now-600000)
  db.prepare(`INSERT OR REPLACE INTO story_cursor VALUES(?,?,?,?,?,?,?)`)
    .run(...scope,now,part.anchor,part.story.id,part.direction,Number(part.related))
}
export function latestPointer(story:Story):Part{
  return {story,anchor:story.id,direction:'backward',related:true}
}
const voices=(scope:Scope,link?:Link):Scope[]=>link?[scope,[link.room,link.member]]:[scope]
function find(db:DatabaseSync,scope:Scope,link:Link|undefined,first:boolean,boundary?:number,anchor?:number){
  const order=first?'ASC':'DESC'
  const rows:Story[]=[]
  for(const [grant,member] of voices(scope,link)){
    const row=db.prepare(`SELECT n.id,n.at,n.body FROM friend_notes n JOIN friends f USING(grant_id,member)
      WHERE n.grant_id=? AND n.member=? AND f.paused=0 AND n.kind='经历'
      ${boundary?`AND n.id ${first?'>':'<'} ?`:''}
      ${anchor?`AND n.id<>? AND n.body<>(SELECT body FROM friend_notes WHERE id=?)
        AND EXISTS(SELECT 1 FROM note_topics a JOIN note_topics b ON a.topic=b.topic
                   WHERE a.note=? AND b.note=n.id)`:''}
      ORDER BY n.id ${order} LIMIT 1`).get(grant,member,...(boundary?[boundary]:[]),...(anchor?[anchor,anchor,anchor]:[]))
    if(row) rows.push({id:Number(row.id),at:Number(row.at),body:String(row.body),fromRoom:grant!==scope[0]})
  }
  return rows.sort((a,b)=>first?a.id-b.id:b.id-a.id)[0] as Story|undefined
}
export function historyEnds(db:DatabaseSync,scope:Scope,link?:Link){
  return {start:find(db,scope,link,true),end:find(db,scope,link,false)}
}
export const storyQuote=(s:Story)=>(s.fromRoom?'你在群里说过':'你说过')+'「'+s.body+'」'
export const storyStart=/^(?:你还记得|还记得|说说|讲讲|聊聊|回顾一下|给我讲讲|给我说说)?(?:我们|咱们|咱俩|我们俩|我们仨|我和你|你和我)(?:从前|以前|一路走来|之间)?的?(?:故事|回忆时间线|第一段回忆|最早的回忆|共同往事|第一件往事|最初的回忆)(?:是什么|吧)?$/
export const storyNext=/^(?:那[，,]?)?(?:后来|然后|再后来|接下来|再往后|再讲一个|再讲一件|再说一件|再说一个|换一件|换一个回忆|还有别的|再往前|更早的|之前的)(?:呢|呀|吗|吧|的事|发生了什么)?$/
export function storyTurn(db:DatabaseSync,scope:Scope,link:Link|undefined,line:string,now:number){
  if(storyStart.test(line)){
    const story=find(db,scope,link,true)
    if(!story) return {answer:'我还没有记下咱们的经历。'}
    const part:Part={story,anchor:story.id,direction:'forward',related:false}
    return {answer:'最早记下的那件事，'+tellStory(story)+'。',part}
  }
  if(!storyNext.test(line)) return
  const current=storyFocus(db,scope,link,now)
  if(!current||current.direction==='choose')return
  // An episode's own second clause comes before advancing the timeline.
  if(current.direction!=='after'&&/^(?:那[，,]?)?(?:后来|然后|接下来)/.test(line)){
    const next=eventFacts(current.story.body)?.next
    if(next)return {part:{...current,direction:'after' as const},
      answer:(current.story.fromRoom?'你在群里说过':'你说过')+'「'+next+'」。'}
    if(current.direction==='detail')return {part:current,answer:'这件事后面发生了什么，我还没记下来。'}
  }
  if(current.direction==='detail'&&!/再后来|再往后/.test(line))return
  const forward=/后来|然后|接下来|往后/.test(line)?true:/往前|更早|之前/.test(line)?false:current.direction==='forward'
  const story=find(db,scope,link,forward,current.story.id,current.related?current.anchor:undefined)
  if(!story) return {answer:forward?'再往后，我还没记下别的相关经历。':'再往前，我没找到别的相关经历。'}
  const part:Part={story,anchor:current.anchor,related:!!current.related,direction:forward?'forward':'backward'}
  return {part,answer:(forward?'后来，':'更早一点，')+tellStory(story)+'。'}
}

// A detail question reads only the specific story that was successfully
// delivered (or just recorded). Re-resolve scope after every link change.
export function storyFocus(db:DatabaseSync,scope:Scope,link:Link|undefined,now:number,choice?:1|2):Part|undefined{
  const row=db.prepare(`SELECT * FROM story_cursor WHERE grant_id=? AND member=? AND at BETWEEN ? AND ?`)
    .get(...scope,now-600000,now)
  if(!row) return
  // Revalidate both references, including a linked group, on every turn.
  const resolve=(id:number)=>visibleStory(db,scope,link,id)
  const first=resolve(Number(row.anchor))
  const last=row.last===row.anchor?first:resolve(Number(row.last))
  if(!first||!last)return
  if(choice&&row.direction!=='choose')return
  return {story:choice===1?first:last,anchor:first.id,direction:row.direction as Part['direction'],related:!!row.related}
}

export function visibleStory(db:DatabaseSync,scope:Scope,link:Link|undefined,id:number):Story|undefined{
  for(const [g,m] of voices(scope,link)){
    const note=db.prepare(`SELECT n.id,n.at,n.body FROM friend_notes n JOIN friends f USING(grant_id,member)
      WHERE n.id=? AND n.grant_id=? AND n.member=? AND n.kind='经历' AND f.paused=0`).get(id,g,m)
    if(note)return {id:Number(note.id),at:Number(note.at),body:String(note.body),fromRoom:g!==scope[0]}
  }
}
