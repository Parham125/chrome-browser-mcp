const tabs=new Map(), idle=20000, busy=60000

// Serialized into the page's isolated world, so it can only use its own arguments and globals
async function overlay({action,x,y,from,clicks=1,drag,hold}){
    let s=globalThis.chromeMcpOverlay
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    const dismiss=()=>{
        const {host}=s
        clearTimeout(s.timer)
        globalThis.chromeMcpOverlay=null
        host.animate([{opacity:1},{opacity:0}],{duration:400,fill:"forwards"})
        setTimeout(()=>host.remove(),400)
    }
    if(action==="clear"){
        if(s) dismiss()
        return
    }
    if(action==="conceal"){
        if(!s) return
        s.host.style.setProperty("visibility","hidden","important")
        if(!document.hidden) await Promise.race([new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),wait(150)])
        return
    }
    if(!document.documentElement) return
    const still=matchMedia("(prefers-reduced-motion: reduce)").matches
    if(!s){
        const svg=(name,attributes,parent)=>{
            const node=document.createElementNS("http://www.w3.org/2000/svg",name)
            for(const [key,value] of Object.entries(attributes)) node.setAttribute(key,value)
            parent.append(node)
            return node
        }
        const host=document.createElement("div"), root=host.attachShadow({mode:"closed"}), sheet=new CSSStyleSheet()
        for(const [key,value] of Object.entries({all:"initial",position:"fixed",inset:"0",margin:"0",width:"100%",height:"100%",border:"0",padding:"0",background:"transparent",overflow:"hidden","pointer-events":"none","z-index":"2147483647"})) host.style.setProperty(key,value,"important")
        host.setAttribute("aria-hidden","true")
        host.popover="manual"
        sheet.replaceSync(`
            .glow{position:absolute;inset:0;box-shadow:inset 0 0 0 2px rgb(255 122 41/.75),inset 0 0 18px rgb(255 122 41/.55),inset 0 0 70px rgb(255 122 41/.35);will-change:opacity;animation:breathe 2.8s ease-in-out infinite alternate}
            .cursor{position:absolute;left:0;top:0;visibility:hidden;will-change:transform}
            .cursor.on{visibility:inherit}
            .cursor svg{display:block;width:36px;height:36px;margin:-3.6px 0 0 -4.8px;transform-origin:4.8px 3.6px;overflow:visible;filter:drop-shadow(0 2px 4px rgb(60 20 0/.4))}
            .ring{position:absolute;left:-22px;top:-22px;width:44px;height:44px;box-sizing:border-box;border:3px solid rgb(255 122 41);border-radius:50%;background:rgb(255 122 41/.25);opacity:0}
            @keyframes breathe{from{opacity:.55}to{opacity:1}}
            @media (prefers-reduced-motion:reduce){.glow{animation:none;opacity:.85}}
        `)
        root.adoptedStyleSheets=[sheet]
        const glow=document.createElement("div"), cursor=document.createElement("div"), ring=document.createElement("div")
        glow.className="glow"
        cursor.className="cursor"
        ring.className="ring"
        cursor.append(ring)
        const arrow=svg("svg",{viewBox:"0 0 30 30"},cursor)
        svg("path",{d:"M4 3 L24.5 12.2 L15.6 15.4 L11.8 24.2 Z",fill:"#f96a1b",stroke:"#fff","stroke-width":"2.2","stroke-linejoin":"round"},arrow)
        root.append(glow,cursor)
        s=globalThis.chromeMcpOverlay={host,cursor,arrow,ring,above:new Set()}
        if(!still) glow.animate([{opacity:0},{opacity:0.55}],{duration:350})
    }
    const {host,cursor,arrow,ring}=s
    if(!host.isConnected) document.documentElement.append(host)
    // Dialogs and popovers opened since the last call sit above the overlay, so reopen it on top of them
    const above=[...document.querySelectorAll(":modal,:popover-open,:fullscreen")].filter(node=>node!==host)
    if(host.matches(":popover-open") && above.some(node=>!s.above.has(node))) host.hidePopover()
    if(!host.matches(":popover-open")) host.showPopover()
    s.above=new Set(above)
    host.style.setProperty("visibility","visible","important")
    clearTimeout(s.timer)
    s.timer=setTimeout(dismiss,hold)
    const place=point=>{
        s.point=point
        cursor.style.transform="translate("+point[0]+"px,"+point[1]+"px)"
        cursor.classList.add("on")
    }
    if(!s.point && from) place(from)
    if(action==="show") return
    const [tx,ty]=[x??innerWidth/2,y??innerHeight/2], animated=!still && !document.hidden
    if(tx<0 || ty<0 || tx>innerWidth || ty>innerHeight) return
    const [sx,sy]=s.point||[innerWidth/2,innerHeight/2], distance=Math.hypot(tx-sx,ty-sy)
    place([tx,ty])
    if(animated && distance>2){
        // Bend the path slightly so it reads as a hand movement; drags follow the real straight path
        const bend=drag?0:Math.min(distance*0.14,70)*(tx<sx?-1:1), cx=(sx+tx)/2+(ty-sy)/distance*bend, cy=(sy+ty)/2-(tx-sx)/distance*bend
        const frames=Array.from({length:25},(_,i)=>{
            const t=i/24, u=1-t
            return {transform:"translate("+(u*u*sx+2*u*t*cx+t*t*tx)+"px,"+(u*u*sy+2*u*t*cy+t*t*ty)+"px)"}
        })
        const duration=drag||Math.min(220+distance*0.45,650)
        cursor.animate(frames,{duration,easing:drag?"linear":"cubic-bezier(.35,0,.15,1)"})
        await wait(duration)
    }
    if(action==="press" && animated) for(let i=0;i<clicks;i++){
        arrow.animate([{transform:"scale(1)"},{transform:"scale(.78)",offset:0.35},{transform:"scale(1)"}],{duration:220,delay:i*130})
        ring.animate([{transform:"scale(.2)",opacity:1},{transform:"scale(1)",opacity:0}],{duration:450,delay:i*130,easing:"ease-out"})
    }
    return {point:[tx,ty],animated}
}

// Effects are decoration: pages that refuse scripts or hang must never fail or stall the tool call
function inject(tabId,options){
    return Promise.race([chrome.scripting.executeScript({target:{tabId},injectImmediately:true,func:overlay,args:[options]}),new Promise(resolve=>setTimeout(resolve,1500))]).then(r=>r?.[0]?.result,()=>null)
}

export function show(tabId,working){
    const tab=tabs.get(tabId)||{}, hold=working?busy:idle
    tabs.set(tabId,{...tab,concealed:false,until:Date.now()+hold})
    return inject(tabId,{action:"show",from:tab.point||null,hold})
}

// A new document drops the overlay, so put it back while the agent is still active
export function restore(tabId){
    const tab=tabs.get(tabId)
    if(tab && !tab.concealed && tab.until>Date.now()) inject(tabId,{action:"show",from:tab.point||null,hold:tab.until-Date.now()})
}

export function conceal(tabId){
    tabs.set(tabId,{...tabs.get(tabId),concealed:true})
    return inject(tabId,{action:"conceal"})
}

export function clear(tabId){
    if(tabs.delete(tabId)) inject(tabId,{action:"clear"})
}

export async function point(tabId,[x,y],options={}){
    const result=await inject(tabId,{action:"move",x,y,from:tabs.get(tabId)?.point||null,hold:busy,...options})
    if(result && tabs.has(tabId)) tabs.get(tabId).point=result.point
    return !!result?.animated
}
