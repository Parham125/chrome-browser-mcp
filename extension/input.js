const keys=new Map(Object.entries({Enter:13,Tab:9,Escape:27,Backspace:8,Delete:46,ArrowLeft:37,ArrowRight:39,ArrowUp:38,ArrowDown:40,Home:36,End:35,PageUp:33,PageDown:34,Space:32}))
for(let i=1;i<=12;i++) keys.set("F"+i,111+i)
const flags=new Map(Object.entries({alt:1,ctrl:2,control:2,cmd:4,meta:4,shift:8}))

function mask(names){
    return names.reduce((bits,name)=>{
        if(!flags.has(name.toLowerCase())) throw Error("Unknown modifier "+name)
        return bits|flags.get(name.toLowerCase())
    },0)
}

export async function computer(send,a){
    const modifiers=mask((a.modifiers||"").split(/[+\s]+/).filter(Boolean))
    if(a.action==="type") return send("Input.insertText",{text:a.text})
    if(a.action==="key"){
        for(const chord of a.text.trim().split(/\s+/)){
            const parts=chord==="+"?["+"]:chord.split("+"), raw=parts.pop()
            const bits=modifiers|mask(parts)
            const name=[...keys.keys()].find(k=>[k.toLowerCase(),k.toLowerCase().replace("arrow","")].includes(raw.toLowerCase()))
            if(!name && raw.length!==1) throw Error("Unknown key "+raw)
            const key=name==="Space"?" ":name||(bits&8?raw.toUpperCase():raw)
            const code=name||(/^[a-z]$/i.test(raw)?"Key"+raw.toUpperCase():/\d/.test(raw)?"Digit"+raw:"")
            const event={key,code,windowsVirtualKeyCode:keys.get(name)||key.toUpperCase().charCodeAt(0),modifiers:bits}
            const text=bits&7?"":key==="Enter"?"\r":key.length===1?key:""
            const commands=bits&6 && key.toLowerCase()==="a"?["selectAll"]:[]
            await send("Input.dispatchKeyEvent",{...event,type:text?"keyDown":"rawKeyDown",text,commands})
            await send("Input.dispatchKeyEvent",{...event,type:"keyUp"})
        }
        return
    }
    const drag=a.action==="left_click_drag", button=a.action==="right_click"?"right":"left"
    const [x,y]=a.coordinate||(a.action==="scroll"?await send("Page.getLayoutMetrics").then(({cssVisualViewport:v})=>[Math.round(v.clientWidth/2),Math.round(v.clientHeight/2)]):[])
    if(!Number.isFinite(x) || !Number.isFinite(y)) throw Error("Provide a ref or coordinate")
    const mouse=(type,extra={})=>send("Input.dispatchMouseEvent",{type,x,y,modifiers,...extra})
    if(a.action==="hover") return mouse("mouseMoved")
    if(a.action==="scroll"){
        const dir=a.scroll_direction||"down", delta=(a.scroll_amount??3)*100
        await mouse("mouseWheel",{deltaX:dir==="left"?-delta:dir==="right"?delta:0,deltaY:dir==="up"?-delta:dir==="down"?delta:0})
        // Wheel scrolling is animated; let it settle so a following screenshot or read sees the new position
        return new Promise(resolve=>setTimeout(resolve,300))
    }
    const count=new Map([["left_click",1],["right_click",1],["double_click",2],["triple_click",3],["left_click_drag",1]]).get(a.action)
    if(!count) throw Error("Unknown mouse action")
    const [sx,sy]=drag?a.start_coordinate:[x,y]
    await mouse("mouseMoved",{x:sx,y:sy})
    for(let clickCount=1;clickCount<=count;clickCount++){
        await mouse("mousePressed",{x:sx,y:sy,button,clickCount,buttons:button==="right"?2:1})
        try{
            if(drag) for(let i=1;i<=12;i++){
                if(a.duration) await new Promise(resolve=>setTimeout(resolve,a.duration/12))
                await mouse("mouseMoved",{x:sx+(x-sx)*i/12,y:sy+(y-sy)*i/12,button,buttons:1})
            }
        }finally{await mouse("mouseReleased",{button,clickCount})}
    }
}
