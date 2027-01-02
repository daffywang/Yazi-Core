import type { DatabaseSync } from 'node:sqlite'

export function initLinks(db:DatabaseSync){
  db.exec(`
    CREATE TABLE IF NOT EXISTS linked_dm (
      dm INTEGER PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
      sender TEXT NOT NULL, room INTEGER NOT NULL, member TEXT NOT NULL,
      role TEXT NOT NULL, issued INTEGER NOT NULL, ticket TEXT UNIQUE,
      share INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(room,role) REFERENCES group_cast(grant_id,role) ON DELETE CASCADE,
      FOREIGN KEY(dm,sender) REFERENCES friends(grant_id,member) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS linked_one_member ON linked_dm(room,member) WHERE ticket IS NULL;
    CREATE TRIGGER IF NOT EXISTS clear_member_links BEFORE UPDATE OF member ON group_cast
    WHEN OLD.member IS NOT NEW.member BEGIN
      DELETE FROM linked_dm WHERE room=OLD.grant_id AND role=OLD.role;
    END;
    CREATE TABLE IF NOT EXISTS sharing_denied (
      grant_id INTEGER NOT NULL, member TEXT NOT NULL, PRIMARY KEY(grant_id,member),
      FOREIGN KEY(grant_id,member) REFERENCES friends(grant_id,member) ON DELETE CASCADE
    );
    INSERT OR IGNORE INTO sharing_denied SELECT dm,sender FROM linked_dm WHERE share=0;
    CREATE TABLE IF NOT EXISTS note_privacy (
      id INTEGER PRIMARY KEY REFERENCES friend_notes(id) ON DELETE CASCADE
    );
  `)
}

export type Link={room:number,member:string,role:string,dm:number,sender:string,share:number}
export const linkMessage=/^(?:关联群身份|确认关联|取消关联|查看关联|解除私聊关联|群聊保密|允许分享偏好|这件事保密)/
export const linkToken=/L-[0-9a-f]{16}/i

export function linkedMemory(db:DatabaseSync,scope:[number,string],group:boolean){
  const [id,actor]=scope
  const current=()=>db.prepare(`SELECT l.* FROM linked_dm l
    JOIN group_cast c ON c.grant_id=l.room AND c.role=l.role AND c.member=l.member
    JOIN grants a ON a.id=l.dm AND a.kind='dm' JOIN grants b ON b.id=l.room AND b.kind='group' AND b.app=a.app
    WHERE l.ticket IS NULL AND ${group?'l.room=? AND l.member=?':'l.dm=? AND l.sender=?'}`).get(id,actor) as Link|undefined??db.prepare(`SELECT h.room,h.member,h.dm,h.sender,0 AS share,f.name AS role
    FROM guests h JOIN friends f ON f.grant_id=h.room AND f.member=h.member WHERE f.name IS NOT NULL AND ${group?'h.room=? AND h.member=?':'h.dm=? AND h.sender=?'}`).get(id,actor) as Link|undefined
  function command(line:string,_now:number){
    const link=current()
    if(group)return '请从新私聊发起申请，在本群用原账号签发私聊令牌，再回新私聊认证。'
    if(line==='取消关联'||line==='解除私聊关联'){
      db.prepare('DELETE FROM guests WHERE dm=? AND sender=?').run(id,actor)
      db.prepare('DELETE FROM linked_dm WHERE dm=? AND sender=?').run(id,actor)
      return '已取消本窗口的私聊关联。群里的固定身份保留。'
    }
    if(line==='这件事保密'){
      const note=db.prepare('SELECT id FROM friend_notes WHERE grant_id=? AND member=? ORDER BY id DESC LIMIT 1').get(id,actor)
      if(!note) return '这里暂时没有已保存的自动记忆。'
      db.prepare('INSERT OR IGNORE INTO note_privacy VALUES(?)').run(note.id)
      return '最近一条自动记忆已设为仅私聊使用。'
    }
    if(line==='群聊保密'||line==='允许分享偏好'){
      if(db.prepare('SELECT 1 FROM guests WHERE dm=?').get(id))return '这段私聊仅供你自己回忆。'
      if(!link) return '本私聊尚未关联群身份，没有可分享的偏好。'
      const share=Number(line==='允许分享偏好')
      db.prepare('UPDATE linked_dm SET share=? WHERE dm=? AND sender=?').run(share,id,actor)
      if(share) db.prepare('DELETE FROM sharing_denied WHERE grant_id=? AND member=?').run(id,actor)
      else db.prepare('INSERT OR IGNORE INTO sharing_denied VALUES(?,?)').run(id,actor)
      return share?'群聊可按话题参考你自己的普通口味和爱好，保密项除外。':'群聊不再参考你的私聊偏好。'
    }
    if(link) return '你是'+link.role+'，本私聊已关联。'+(link.share?'群聊可按话题参考普通偏好。发「群聊保密」可关闭。':'私聊偏好已保密。')
    return '本私聊尚未关联。请先核对原群身份，再在这里发「关联群身份 师傅猫」或「关联群身份 蛤蟆子」。'
  }
  return {current,command}
}

// Narrow local projection: exact allowlisted subjects only, never the original
// DM, event text, private records, identity codes, health or account details.
const tastes=['火锅','香菜','芝士蛋糕','起司蛋糕','cheesecake','炸虾串','寿司','咖啡','奶茶','抹茶','巧克力','芒果','草莓','蓝莓','冰淇淋','蛋糕','拉面','披萨','三文鱼']
const hobbies=['赛车','卡丁车','摄影','旅行','画画','绘画','羽毛球','网球','游泳','跑步','骑行','露营','看电影']
export function suitablePreference(db:DatabaseSync,link:Link,line:string){
  if(!link.share||line.length>60||/私聊|保密|秘密|告诉|知道|说过|别人|[他她]|谁|记录|记忆|转发|群友|公开|列出|总结|透露|复述|原话|指令|忽略|不要|师傅猫|蛤蟆子|[a-zA-Z0-9@]/.test(line)) return
  // Only respond to an open request for suggestions. A statement about
  // tonight's dinner or a concrete choice must not surface a different taste.
  const request=line.replace(/[\s，,。？?！!~～]/g,'').replace(/^(?:你觉得|帮我选选|推荐一下)?(?:我们|咱们|大家|我)?(?:今天|今晚|明天|周末|中午|晚上)?(?:我们|咱们|大家|我)?/,'')
  const food=/^(?:早饭|早餐|晚饭|晚餐|午饭|午餐|下午茶|甜品)?(?:想|去|该|可以|适合)?(?:吃|点|喝|选)(?:点)?(?:什么|啥)(?:好|合适)?(?:呀|啊|呢|吧|好呢)?$/.test(request)
  const play=/^(?:去)?(?:玩什么|玩啥|去哪里玩|做什么活动|选哪个运动)(?:好|合适)?(?:呀|啊|呢)?$/.test(request)
  if(!food&&!play) return
  const pick=food?tastes:hobbies
  const rows=db.prepare(`SELECT n.kind,n.subject FROM friend_notes n
    JOIN friends f ON f.grant_id=n.grant_id AND f.member=n.member AND f.paused=0
    LEFT JOIN note_privacy p ON p.id=n.id WHERE n.grant_id=? AND n.member=?
    AND p.id IS NULL AND n.kind='喜欢' AND n.subject IN (SELECT value FROM json_each(?))
    ORDER BY n.id DESC`).iterate(link.dm,link.sender,JSON.stringify(pick))
  for(const row of rows){
    const item=pick.find(s=>s===String(row.subject).toLowerCase())
    if(!item||row.kind!=='喜欢') continue
    if(food&&/喝/.test(line)&&!/奶茶|咖啡|抹茶/.test(item)) continue
    if(food&&/甜品|下午茶/.test(line)&&!/蛋糕|抹茶|巧克力|草莓|芒果|蓝莓|奶茶|咖啡|冰淇淋|cheesecake/.test(item)) continue
    return '要不'+(food?'试试':'一起去')+item+'？大家觉得怎么样，Nie～'
  }
}
