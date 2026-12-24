import {run,detach,allowed,resetCanceled} from "./page.js"
import {clear} from "./effects.js"

const owners=new Map(), current=new Map(), groups=new Map(), queues=new Map(), names=new Map(), seen=new Map()
const agents=["Agent","Claude Code","Codex","Antigravity","Cursor","Windsurf","Gemini"]
const colors=["blue","green","purple","orange","cyan","pink","yellow","red","grey"]
let color=0, settings, socket, retry, heartbeat, delay=1000, status="Disconnected", nextAttempt=0
// Ownership lives in local storage so an extension reload keeps it. Tab and group ids restart with the browser, so a tab is only kept while it still sits in its session's saved group
const ready=Promise.all([chrome.storage.local.get({token:"",port:17878,paused:false,owners:[],current:[],groups:[],color:0}),chrome.tabs.query({})]).then(([saved,tabs])=>{
    settings={token:saved.token,port:saved.port,paused:saved.paused}
    color=saved.color
    const savedGroups=new Map(saved.groups)
    for(const [id,s] of saved.owners) if(tabs.some(t=>t.id===id && t.groupId!==-1 && t.groupId===savedGroups.get(s))) owners.set(id,s)
    for(const [s,id] of saved.current) if(owners.get(id)===s) current.set(s,id)
    for(const [s,id] of saved.groups) if(tabs.some(t=>t.groupId===id && owners.get(t.id)===s)) groups.set(s,id)
    chrome.alarms.create("watchdog",{periodInMinutes:0.5})
    connect()
})

function persist(){
    return chrome.storage.local.set({owners:[...owners],current:[...current],groups:[...groups],color})
}

function enqueue(s,task){
    const job=(queues.get(s)||ready).catch(()=>{}).then(task)
    queues.set(s,job)
    job.finally(()=>{if(queues.get(s)===job) queues.delete(s)}).catch(()=>{})
    return job
}

async function own(s,id){
    owners.set(id,s)
    current.set(s,id)
    await persist()
    let groupId=groups.get(s)
    if(groupId!==undefined){
        try{
            await chrome.tabs.group({groupId,tabIds:id})
            return
        }catch{}
    }
    groupId=await chrome.tabs.group({tabIds:id})
    groups.set(s,groupId)
    const name=names.get(s)||"Agent", taken=new Set((await chrome.tabGroups.query({})).filter(g=>g.id!==groupId).map(g=>g.title))
    let title=name
    for(let n=2;taken.has(title);n++) title=name+" "+n
    await chrome.tabGroups.update(groupId,{title,color:colors[color++%colors.length]})
    await persist()
}

function forget(id){
    const s=owners.get(id)
    owners.delete(id)
    if(current.get(s)===id) current.delete(s)
    if(![...owners.values()].includes(s)) groups.delete(s)
    return persist()
}

chrome.tabs.onRemoved.addListener(id=>ready.then(()=>{
    if(owners.has(id)) return forget(id)
}))
chrome.tabs.onCreated.addListener(tab=>ready.then(()=>{
    const s=owners.get(tab.openerTabId)
    if(s) enqueue(s,async()=>{
        if(owners.get(tab.openerTabId)===s && !owners.has(tab.id)) await own(s,tab.id)
    })
}))
// A tab the user moves into a session's group is shared with that agent, moving it out revokes access
chrome.tabs.onUpdated.addListener((id,change)=>{
    if(change.groupId!==undefined) ready.then(()=>{
        const s=[...groups].find(([,g])=>g===change.groupId)?.[0], owner=owners.get(id)
        if(s && owner!==s){
            if(current.get(owner)===id) current.delete(owner)
            owners.set(id,s)
            return persist()
        }
        // Skip while own() is still creating the owner's group; ungrouping always revokes
        if(!s && owner!==undefined && (change.groupId===-1 || groups.has(owner))){
            clear(id)
            return forget(id)
        }
    })
})
chrome.tabGroups.onRemoved.addListener(group=>ready.then(()=>{
    for(const [s,id] of groups) if(id===group.id) groups.delete(s)
    return persist()
}))

async function call(s,tool,a,ws){
    const ids=[...owners.keys()].filter(id=>owners.get(id)===s)
    if(a.tabId!=null && (!Number.isInteger(a.tabId) || !ids.includes(a.tabId))) throw Error("Tab "+a.tabId+" is not owned by this session")
    const describe=t=>[t.id===current.get(s)?"*":"-",t.id,t.title,t.pendingUrl||t.url].join(" ")
    if(tool==="tabs_context") return (await Promise.all(ids.map(id=>chrome.tabs.get(id)))).map(describe).join("\n")||"No tabs"
    let id=a.tabId??current.get(s)??ids[0]
    if(tool==="navigate" && !["back","forward","reload"].includes(a.url)) a.url=allowed(a.url)
    if(socket!==ws) throw Error("Disconnected")
    if(tool==="tabs_create" || id===undefined){
        const url=tool==="tabs_create" && a.url?allowed(a.url):null
        const tab=await chrome.tabs.create({url:"about:blank"})
        id=tab.id
        await own(s,id)
        // Attach before loading the URL so load-time console and network events are recorded
        if(url) await run(tab,"navigate",{url},()=>socket===ws && owners.get(id)===s)
        if(tool==="tabs_create") return describe(await chrome.tabs.get(id))
    }
    if(socket!==ws) throw Error("Disconnected")
    if(tool==="tabs_close"){
        await chrome.tabs.remove(id)
        await forget(id)
        return "Closed tab "+id
    }
    const tab=await chrome.tabs.get(id)
    if(tool==="tabs_select" || !current.has(s)){
        current.set(s,id)
        await persist()
        if(tool==="tabs_select") return describe(await chrome.tabs.update(id,{active:true}))
    }
    allowed(tab.url)
    if(tab.pendingUrl) allowed(tab.pendingUrl)
    return run(tab,tool,a,()=>socket===ws && owners.get(id)===s)
}

function connect(){
    if(settings.paused){status="Paused";return}
    if(!settings.token){status="Token required";return}
    if(socket) return
    if(Date.now()<nextAttempt){
        clearTimeout(retry)
        retry=setTimeout(connect,nextAttempt-Date.now())
        return
    }
    if(!status.startsWith("Waiting")) status="Connecting"
    const ws=socket=new WebSocket("ws://127.0.0.1:"+settings.port+"/ext")
    const send=data=>{if(socket===ws && ws.readyState===1) ws.send(JSON.stringify(data))}
    let last=Date.now(), authenticated=false
    ws.onopen=()=>send({type:"hello",token:settings.token,version:1})
    heartbeat=setInterval(()=>{
        if(!authenticated || Date.now()-last>45000) ws.close()
        else send({type:"ping"})
    },20000)
    ws.onmessage=e=>{
        if(socket!==ws) return
        const msg=JSON.parse(e.data), {session:s,id,type}=msg
        last=Date.now()
        if(type==="welcome" && msg.version===1){
            authenticated=true
            status="Connected"
            delay=1000
            return
        }
        if(!authenticated || !s) return
        // Keep ownership so an agent that comes back with the same session id gets its tabs and group again
        if(type==="session_end") enqueue(s,async()=>{
            for(const [tabId,owner] of owners) if(owner===s) await detach(tabId)
        })
        if(type==="call" && msg.name) names.set(s,msg.name)
        if(type==="call") seen.set(s,Date.now())
        if(type==="call") enqueue(s,async()=>{
            if(socket!==ws) return
            try{
                // A hung page command must not block the session's queue forever; the daemon gives up at 60s
                const result=await Promise.race([call(s,msg.tool,msg.args||{},ws),new Promise((_,reject)=>setTimeout(()=>reject(Error(msg.tool+" did not finish within 50s, the page may be stuck. Try again, or navigate with reload")),50000))])
                const content=Array.isArray(result)?result:[{type:"text",text:String(result)}]
                send({type:"result",id,ok:true,content})
            }catch(e){send({type:"result",id,ok:false,error:e.message})}
        })
    }
    ws.onclose=e=>{
        if(socket!==ws) return
        socket=null
        clearInterval(heartbeat)
        status=e.code===4003?"Token rejected":!authenticated && e.code===1006?"Waiting for an agent to start the server":"Disconnected, retrying"
        nextAttempt=Date.now()+delay
        retry=setTimeout(connect,delay)
        delay=Math.min(delay*2,5000)
    }
}

chrome.alarms.onAlarm.addListener(()=>ready.then(connect))
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
    ready.then(async()=>{
        if(msg.type==="stop" || msg.type==="save"){
            if(msg.type==="save" && (!msg.token || !Number.isInteger(msg.port) || msg.port<1 || msg.port>65535)) throw Error("Enter a token and valid port")
            settings=msg.type==="stop"?{...settings,paused:true}:{token:msg.token,port:msg.port,paused:false}
            clearTimeout(retry)
            clearInterval(heartbeat)
            socket?.close()
            socket=null
            nextAttempt=0
            delay=1000
            await chrome.storage.local.set(settings)
            if(settings.paused) await Promise.all([...owners.keys()].map(detach))
            else resetCanceled()
            connect()
        }
        const [all,tabs]=await Promise.all([chrome.tabGroups.query({}),chrome.tabs.query({})])
        const known=[...agents,...names.values()], list=all.map(g=>{
            const s=[...groups].find(([,id])=>id===g.id)?.[0]
            return {id:g.id,title:g.title,color:g.color,tabs:tabs.filter(t=>t.groupId===g.id).map(t=>t.id),state:s===undefined?"Left over":Date.now()-(seen.get(s)||0)<1800000?"Working":"Idle"}
        }).filter(g=>g.state!=="Left over" || known.some(name=>g.title===name || g.title.startsWith(name+" ") && /^\d+$/.test(g.title.slice(name.length+1))))
        if(msg.type==="close" || msg.type==="close_unused"){
            const closing=list.filter(g=>msg.type==="close"?g.id===msg.groupId:g.state!=="Working").flatMap(g=>g.tabs)
            if(closing.length) await chrome.tabs.remove(closing)
        }
        if(msg.type==="ungroup"){
            const ids=list.find(g=>g.id===msg.groupId)?.tabs||[]
            if(ids.length) await chrome.tabs.ungroup(ids)
            for(const id of ids) if(owners.has(id)){
                await detach(id)
                await forget(id)
            }
        }
        respond({status,groups:list.map(({tabs,...g})=>({...g,tabs:tabs.length}))})
    }).catch(e=>respond({error:e.message}))
    return true
})
