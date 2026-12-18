const token=document.querySelector("#token"), port=document.querySelector("#port"), state=document.querySelector("#state")
const list=document.querySelector("section"), error=document.querySelector("[role=alert]")

async function refresh(type="status"){
    try{
        const data=await chrome.runtime.sendMessage({type, token:token.value.trim(), port:port.valueAsNumber})
        if(data.error) throw Error(data.error)
        state.textContent=data.status
        state.dataset.live=data.status==="Connected"
        list.replaceChildren()
        if(!data.sessions.length) list.textContent="No active sessions"
        for(const [name,count] of data.sessions){
            const row=document.createElement("div"), id=document.createElement("code")
            id.textContent=name
            row.append(id, count===1?"1 tab":count+" tabs")
            list.append(row)
        }
        error.textContent=""
    }catch(e){error.textContent=e.message}
}

document.querySelector("form").onsubmit=e=>{
    e.preventDefault()
    refresh("save")
}
document.querySelector("#stop").onclick=()=>refresh("stop")
chrome.storage.local.get({token:"",port:17878}).then(settings=>{
    token.value=settings.token
    port.value=settings.port
    refresh()
    setInterval(()=>refresh(),1000)
})
