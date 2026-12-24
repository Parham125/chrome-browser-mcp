import {computer} from "./input.js"
import {show,restore,conceal,clear,point} from "./effects.js"

const states=new Map(), canceled=new Set(), waiters=new Map()
const interactive=new Set("button link textbox searchbox combobox checkbox radio menuitem tab switch slider option listbox heading".split(" "))
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const stale=ref=>Error("Unknown or stale ref "+ref+", call read_page or find again")
const truncate=text=>text.length>50000?text.slice(0,50000)+"\n[truncated]":text
const cancelMessage="Debugger canceled by user. Save and reconnect in the extension popup."

export function allowed(raw){
    const value=raw.trim()
    const url=new URL(/^[a-z][\w+.-]*:/i.test(value) && !/^[\w.-]+:\d+/.test(value)?value:(/^(localhost|127\.|\[::1\])/i.test(value)?"http://":"https://")+value)
    const host=url.hostname.replace(/\.$/,"")
    if(!["https:","http:","file:","data:","blob:"].includes(url.protocol) && url.href!=="about:blank" || host==="chromewebstore.google.com" || host==="chrome.google.com" && url.pathname.startsWith("/webstore")) throw Error("Blocked URL "+value)
    return url.href
}

export async function detach(tabId){
    states.delete(tabId)
    clear(tabId)
    await chrome.debugger.detach({tabId}).catch(()=>{})
}

export function resetCanceled(){
    canceled.clear()
}

chrome.debugger.onDetach.addListener(({tabId},reason)=>{
    states.delete(tabId)
    clear(tabId)
    if(reason==="canceled_by_user") canceled.add(tabId)
})

function push(buffer,item){
    buffer.push(item)
    if(buffer.length>1000) buffer.shift()
}

chrome.debugger.onEvent.addListener(({tabId},method,p)=>{
    const state=states.get(tabId)
    if(!state) return
    if(method==="Page.frameNavigated" && !p.frame.parentId){
        state.generation++
        state.refs.clear()
        state.ids.clear()
    }
    if(method==="Page.domContentEventFired") restore(tabId)
    // An open dialog blocks every page command for the tab. Alerts only have OK, so accept them; leave the rest to handle_dialog and release the call that is waiting on the page
    if(method==="Page.javascriptDialogOpening"){
        const text=p.type+" dialog "+JSON.stringify(p.message)+(p.type==="prompt" && p.defaultPrompt?" with default "+JSON.stringify(p.defaultPrompt):"")
        if(p.type==="alert"){
            chrome.debugger.sendCommand({tabId},"Page.handleJavaScriptDialog",{accept:true}).catch(()=>{})
            push(state.logs,{level:"dialog",text:text+" accepted"})
        }else{
            state.dialog=p.type
            push(state.logs,{level:"dialog",text:text+" waiting for handle_dialog"})
            for(const resolve of waiters.get(tabId)||[]) resolve([{type:"text",untrusted:true,text:"The page opened a "+text+". Answer it with handle_dialog before anything else in this tab."}])
        }
    }
    if(method==="Page.javascriptDialogClosed") state.dialog=null
    if(method==="Runtime.consoleAPICalled") push(state.logs,{level:p.type,text:p.args.map(x=>x.description??JSON.stringify(x.value)??x.type).join(" ")})
    if(method==="Runtime.exceptionThrown") push(state.logs,{level:"error",text:p.exceptionDetails.exception?.description||p.exceptionDetails.text})
    if(method==="Log.entryAdded") push(state.logs,{level:p.entry.level,text:p.entry.text})
    if(!method.startsWith("Network.") || !p.requestId) return
    const row=state.network.findLast(r=>r.id===p.requestId)
    const response=p.redirectResponse||p.response
    if(row && response) Object.assign(row,{status:response.status,type:p.type||row.type,size:response.encodedDataLength})
    if(row && (p.redirectResponse || method==="Network.loadingFinished" || method==="Network.loadingFailed")){
        row.size=p.encodedDataLength??row.size
        row.duration=Math.round((p.timestamp-row.start)*1000)
        if(p.errorText) row.status=p.errorText
    }
    if(method==="Network.requestWillBeSent") push(state.network,{id:p.requestId,start:p.timestamp,method:p.request.method,url:p.request.url,type:p.type||"Other",status:"pending",size:0,duration:null})
})

async function tree(state,send,a,find){
    const generation=state.generation
    const placeholders=new Map()
    if(find){
        const {root}=await send("DOM.getDocument",{depth:-1,pierce:true})
        const pending=[root]
        while(pending.length){
            const node=pending.pop(), attributes=node.attributes||[]
            for(let i=0;i<attributes.length;i+=2) if(attributes[i]==="placeholder") placeholders.set(node.backendNodeId,attributes[i+1])
            for(const child of node.children||[]) pending.push(child)
            for(const shadow of node.shadowRoots||[]) pending.push(shadow)
        }
    }
    const {nodes}=await send("Accessibility.getFullAXTree")
    if(generation!==state.generation) throw Error("Document changed, retry")
    const index=new Map(nodes.map(n=>[n.nodeId,n]))
    const root=a.refId?nodes.find(n=>n.backendDOMNodeId && n.backendDOMNodeId===state.refs.get(a.refId)):nodes[0]
    if(!root) throw stale(a.refId)
    const stack=[[root,0]], lines=[]
    let length=0
    while(stack.length){
        const [node,depth]=stack.pop()
        const role=node.role?.value||"generic", name=node.name?.value||"", id=node.backendDOMNodeId
        const visible=!node.ignored && (name || !["none","generic"].includes(role))
        const match=find?[role,name,placeholders.get(id),node.value?.value,node.description?.value,...(node.name?.sources||[]).map(x=>x.value?.value)].some(x=>String(x??"").toLowerCase().includes(a.query.toLowerCase())):a.filter==="all" || interactive.has(role)
        const show=visible && match && (!find || id)
        if(show){
            if(id && !state.ids.has(id)){
                const ref="ref_"+(++state.counter)
                state.ids.set(id,ref)
                state.refs.set(ref,id)
            }
            const line="  ".repeat(find?0:depth)+role+" "+JSON.stringify(name)+(id?" ["+state.ids.get(id)+"]":"")
            lines.push(line)
            length+=line.length+1
            if(length>50000 || find && lines.length===20) break
        }
        const next=depth+Number(show)
        if(find || next<=(a.maxDepth??30)) for(const child of [...(node.childIds||[])].reverse()) if(index.has(child)) stack.push([index.get(child),next])
    }
    await chrome.storage.session.set({[state.key]:state.counter})
    if(generation!==state.generation) throw Error("Document changed, retry")
    return truncate(lines.join("\n"))||"No matches"
}

export async function run(tab,tool,a,live){
    if(tool!=="screenshot") show(tab.id,true)
    let opened
    const dialog=new Promise(resolve=>opened=resolve)
    waiters.set(tab.id,(waiters.get(tab.id)||new Set()).add(opened))
    try{
        return await Promise.race([execute(tab,tool,a,live),dialog])
    }finally{
        waiters.get(tab.id).delete(opened)
        if(live()) show(tab.id,false)
        else clear(tab.id)
    }
}

async function execute(tab,tool,a,live){
    const tabId=tab.id, target={tabId}
    if(canceled.has(tabId)) throw Error(cancelMessage)
    let state=states.get(tabId)
    const send=async(method,params={})=>{
        if(canceled.has(tabId)) throw Error(cancelMessage)
        if(!live() || states.get(tabId)!==state) throw Error("Debugger disconnected")
        return chrome.debugger.sendCommand(target,method,params)
    }
    if(!state){
        const key="counter"+tabId
        state={key,counter:(await chrome.storage.session.get(key))[key]||0,refs:new Map(),ids:new Map(),generation:0,logs:[],network:[]}
        if(!live()) throw Error("Disconnected")
        // A restarted worker loses track of its own attachments; drop the stale one and attach again (another extension's attachment still fails)
        await chrome.debugger.attach(target,"1.3").catch(async e=>{
            if(!/already attached/i.test(e.message)) throw e
            await chrome.debugger.detach(target).catch(()=>{})
            await chrome.debugger.attach(target,"1.3")
        })
        states.set(tabId,state)
        try{
            for(const domain of ["Page","Runtime","Log","Network","DOM","Accessibility"]) await send(domain+".enable")
        }catch(e){
            await detach(tabId)
            throw e
        }
    }
    if(state.dialog && !["handle_dialog","read_console_messages","read_network_requests"].includes(tool)) throw Error("A "+state.dialog+" dialog is open in this tab, answer it with handle_dialog first. Its text is in read_console_messages")
    if(tool==="handle_dialog"){
        if(!state.dialog) throw Error("No dialog is open in this tab")
        const type=state.dialog
        await send("Page.handleJavaScriptDialog",a.promptText==null?{accept:a.accept}:{accept:a.accept,promptText:a.promptText})
        state.dialog=null
        return (a.accept?"Accepted the ":"Dismissed the ")+type+" dialog"
    }
    const evaluate=async expression=>{
        const {result,exceptionDetails}=await send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true})
        if(exceptionDetails) throw Error(exceptionDetails.exception?.description||exceptionDetails.text)
        return result.value??result.unserializableValue??null
    }
    if(tool==="navigate"){
        const action={back:"goBack",forward:"goForward",reload:"reload"}[a.url]
        const previous=state.generation
        let expectDocument=action==="reload"
        if(action) await chrome.tabs[action](tabId)
        else{
            const {loaderId,errorText}=await send("Page.navigate",{url:a.url})
            if(errorText) throw Error(errorText)
            expectDocument=!!loaderId
        }
        const end=Date.now()+30000
        do{
            await sleep(100)
            if(!live()) throw Error("Disconnected")
            tab=await chrome.tabs.get(tabId)
            allowed(tab.url)
            if(tab.status==="complete" && !tab.pendingUrl && (!expectDocument || previous!==state.generation)) return tab.url+" "+tab.title
        }while(Date.now()<end)
        throw Error("Navigation timed out")
    }
    if(tool==="find" || tool==="read_page") return tree(state,send,a,tool==="find")
    const backendNodeId=state.refs.get(a.ref), generation=state.generation
    const resolve=async(method,params={})=>{
        if(!backendNodeId || generation!==state.generation) throw stale(a.ref)
        try{
            const result=await send(method,{backendNodeId,...params})
            if(generation!==state.generation) throw stale(a.ref)
            return result
        }catch(e){
            if(!backendNodeId || generation!==state.generation || /node|object with given id/i.test(e.message)) throw stale(a.ref)
            throw e
        }
    }
    const locate=async()=>{
        const {model:{border:b}}=await resolve("DOM.getBoxModel")
        return [(b[0]+b[2]+b[4]+b[6])/4,(b[1]+b[3]+b[5]+b[7])/4]
    }
    if(tool==="computer"){
        if(a.ref){
            await resolve("DOM.scrollIntoViewIfNeeded")
            a.coordinate=await locate()
        }
        const drag=a.action==="left_click_drag", start=drag?a.start_coordinate:a.coordinate||(a.action==="scroll"?[]:null)
        if(start && !["type","key"].includes(a.action)){
            const clicks={double_click:2,triple_click:3}[a.action]||1
            const animated=await point(tabId,start,{action:["hover","scroll"].includes(a.action)?"move":"press",clicks})
            // The page may have shifted while the cursor was moving
            if(a.ref){
                a.coordinate=await locate()
                if(!drag && a.coordinate.some((value,i)=>Math.abs(value-start[i])>1)) point(tabId,a.coordinate)
            }
            if(drag && animated){
                a.duration=400
                point(tabId,a.coordinate,{drag:a.duration})
            }
        }
        await computer(send,a)
    }else if(tool==="file_upload") await resolve("DOM.setFileInputFiles",{files:a.paths})
    else if(tool==="form_input"){
        const center=await locate().catch(()=>null)
        if(center) await point(tabId,center,{action:"press"})
        const {object:{objectId}}=await resolve("DOM.resolveNode")
        try{
            const {exceptionDetails}=await send("Runtime.callFunctionOn",{objectId,arguments:[{value:a.value}],functionDeclaration:`function(value){
                if(!this.isConnected) throw Error("Detached")
                const field=["checkbox","radio"].includes(this.type)?"checked":"value"
                const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this),field)?.set
                if(!setter) throw Error("Unsupported form element")
                setter.call(this,value)
                for(const name of ["input","change"]) this.dispatchEvent(new Event(name,{bubbles:true}))
            }`})
            if(exceptionDetails?.exception?.description?.includes("Error: Detached")) throw stale(a.ref)
            if(exceptionDetails) throw Error(exceptionDetails.exception?.description||exceptionDetails.text)
        }finally{await send("Runtime.releaseObject",{objectId}).catch(()=>{})}
    }else if(tool==="screenshot"){
        await conceal(tabId)
        const {cssVisualViewport:v,cssContentSize:c}=await send("Page.getLayoutMetrics")
        const dpr=await evaluate("window.devicePixelRatio")
        const clip={x:a.fullPage?c.x:v.pageX,y:a.fullPage?c.y:v.pageY,width:a.fullPage?c.width:v.clientWidth,height:a.fullPage?c.height:v.clientHeight,scale:1/dpr}
        let {data}=await send("Page.captureScreenshot",{format:"jpeg",quality:80,clip,captureBeyondViewport:!!a.fullPage})
        {
            const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0))
            const bitmap=await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}))
            const width=Math.round(clip.width), height=Math.round(clip.height)
            if(bitmap.width!==width || bitmap.height!==height){
                const canvas=new OffscreenCanvas(width,height)
                canvas.getContext("2d").drawImage(bitmap,0,0,width,height)
                const jpeg=await canvas.convertToBlob({type:"image/jpeg",quality:0.8})
                const output=new Uint8Array(await jpeg.arrayBuffer())
                let raw=""
                for(let i=0;i<output.length;i+=32768) raw+=String.fromCharCode(...output.subarray(i,i+32768))
                data=btoa(raw)
            }
            bitmap.close()
        }
        return [{type:"image",mimeType:"image/jpeg",data},{type:"text",text:v.clientWidth+"x"+v.clientHeight+" viewport"}]
    }else if(tool==="javascript_exec"){
        const value=await evaluate("(async()=>{\n"+a.code+"\n})()")
        return typeof value==="string"?value:JSON.stringify(value)
    }else if(tool==="get_page_text") return truncate(await evaluate(`document.querySelector("article,main")?.innerText||document.body?.innerText||""`))
    else if(tool==="resize_window") await chrome.windows.update(tab.windowId,{width:a.width,height:a.height})
    else if(tool==="wait_for"){
        const timeout=Math.min(a.timeoutMs??10000,30000), end=Date.now()+timeout
        if(!a.text && !a.selector) await sleep(timeout)
        else while(true){
            try{
                if(await evaluate([a.text && "document.body?.innerText.includes("+JSON.stringify(a.text)+")",a.selector && "!!document.querySelector("+JSON.stringify(a.selector)+")"].filter(Boolean).join(" || "))) break
            }catch(e){if(!/context.*destroyed/i.test(e.message)) throw e}
            if(Date.now()>=end) throw Error("Wait timed out")
            await sleep(100)
        }
    }else if(tool==="read_console_messages" || tool==="read_network_requests"){
        const logs=tool==="read_console_messages", buffer=logs?state.logs:state.network
        const pattern=new RegExp((logs?a.pattern:a.urlPattern)||"")
        const rows=buffer.filter(r=>(!a.onlyErrors || r.level==="error") && pattern.test(logs?r.text:r.url)).slice(-(a.limit??100))
        if(a.clear) buffer.length=0
        return JSON.stringify(rows,["method","status","type","url","size","duration","level","text"])
    }else throw Error("Unknown tool "+tool)
    return "OK"
}
