const token=document.querySelector("#token"), port=document.querySelector("#port"), state=document.querySelector("#state")
const list=document.querySelector("section"), error=document.querySelector("[role=alert]"), unused=document.querySelector("#unused")
const colors={grey:"#5f6368",blue:"#1a73e8",red:"#d93025",yellow:"#f9ab00",green:"#188038",pink:"#d01884",purple:"#a142f4",cyan:"#007b83",orange:"#fa903e"}
let shown=""

async function refresh(type="status",extra={}){
    try{
        const data=await chrome.runtime.sendMessage({type, token:token.value.trim(), port:port.valueAsNumber, ...extra})
        if(data.error) throw Error(data.error)
        if(type!=="status") return refresh()
        state.textContent=data.status
        state.dataset.live=data.status==="Connected"
        error.textContent=""
        // Rebuild only on change so a click is never lost to the once a second refresh
        if(JSON.stringify(data.groups)===shown) return
        shown=JSON.stringify(data.groups)
        list.replaceChildren()
        unused.hidden=!data.groups.some(g=>g.state!=="Working")
        if(!data.groups.length) list.textContent="Agent tab groups show up here."
        for(const group of data.groups){
            const row=document.createElement("div"), swatch=document.createElement("i"), text=document.createElement("p"), title=document.createElement("b"), meta=document.createElement("small")
            swatch.style.setProperty("--color",colors[group.color]||colors.grey)
            title.textContent=group.title||"Untitled group"
            meta.textContent=(group.tabs===1?"1 tab, ":group.tabs+" tabs, ")+group.state.toLowerCase()
            meta.dataset.state=group.state
            text.append(title,meta)
            const buttons=[["Ungroup","ungroup","Keep the tabs, remove the group"],["Close","close","Close the group and its tabs"]].map(([label,action,hint])=>{
                const button=document.createElement("button")
                button.type="button"
                button.textContent=label
                button.title=hint
                button.className=action
                button.onclick=()=>refresh(action,{groupId:group.id})
                return button
            })
            row.append(swatch,text,...buttons)
            list.append(row)
        }
    }catch(e){error.textContent=e.message}
}

document.querySelector("form").onsubmit=e=>{
    e.preventDefault()
    refresh("save")
}
document.querySelector("#stop").onclick=()=>refresh("stop")
unused.onclick=()=>refresh("close_unused")
chrome.storage.local.get({token:"",port:17878}).then(settings=>{
    token.value=settings.token
    port.value=settings.port
    refresh()
    setInterval(()=>refresh(),1000)
})
