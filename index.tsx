/*
 * RageX Multi-Tab — Separate Window Mode (via native IPC)
 * Press Ctrl+Shift+G to open RageX in a separate OS window.
 * Discord stays fully usable — no blocking overlay, no frozen clicks.
 */

import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import {
    React,
    createRoot,
    FluxDispatcher,
    MessageStore,
    ChannelStore,
    GuildChannelStore,
    GuildStore,
    RestAPI,
    UserStore,
} from "@webpack/common";
import * as DataStore from "@api/DataStore";
import { addServerListElement, removeServerListElement, ServerListRenderPosition } from "@api/ServerList";

const Native = (window as any).VencordNative?.pluginHelpers?.RageXMultiTab;

const settings = definePluginSettings({
    theme: {
        type: OptionType.SELECT,
        description: "Theme",
        options: [
            { label: "Discord", value: "discord", default: true },
            { label: "Midnight", value: "midnight", },
            { label: "Nord", value: "nord", },
        ],
    },
});

type ThemeName = "discord" | "midnight" | "nord";
type LayoutMode = "1x1" | "1x2" | "1x3" | "1x4" | "2x1" | "2x2" | "2x3" | "2x4" | "focus" | "stacked";
type Density = "compact" | "cozy" | "spacious";

interface Pane {
    id: string;
    channelId: string | null;
    guildId: string | null;
    label: string;
    accent: string;
    density: Density;
    muted: boolean;
    unreadCount: number;
    flash: boolean;
    history: string[];
    historyIdx: number;
}

interface SessionState {
    layout: LayoutMode;
    panes: Pane[];
    activePaneId: string | null;
    pickerOpen: boolean;
    pickerPaneId: string | null;
}

let panelEl: HTMLDivElement | null = null;
let panelRoot: any = null;
let panelOpen = false;
let serverBtn: any = null;
let baseCss = "";
let styleEl: HTMLStyleElement | null = null;

const THEME_CSS: Record<ThemeName, string> = {
    discord: "",
    midnight: "--rx-bg:#0a0a14;--rx-bg2:#12122a;--rx-bg3:#1a1a3e;--rx-text:#e0e0ff;--rx-text2:#9999cc;--rx-accent:#7c3aed;--rx-border:#2a2a4a;--rx-header:#0d0d1f;",
    nord: "--rx-bg:#2e3440;--rx-bg2:#3b4252;--rx-bg3:#434c5e;--rx-text:#eceff4;--rx-text2:#d8dee9;--rx-accent:#88c0d0;--rx-border:#4c566a;--rx-header:#2e3440;",
};

const ACCENT_COLORS = ["#ed4245","#f57c00","#ffb300","#4caf50","#2196f3","#5865f2","#9c27b0","#e91e90","#795548","#607d8b","#ff5722","#00bcd4"];

function log(msg: string) {
    console.log("[RageXMultiTab DEBUG] " + msg);
}

function getGridColCount(layout: LayoutMode): number | null {
    const map: Record<string, number> = { "1x1": 1, "1x2": 2, "1x3": 3, "1x4": 4, "2x1": 1, "2x2": 2, "2x3": 3, "2x4": 4 };
    return map[layout] ?? null;
}
function getGridRows(layout: LayoutMode): number | null {
    if (layout.startsWith("1x")) return 1;
    if (layout.startsWith("2x")) return 2;
    return null;
}
function makePaneId(): string { return `rp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; }
function formatTimestamp(ts: string, full: boolean): string {
    const d = new Date(ts);
    const h = d.getHours().toString().padStart(2, "0");
    const m = d.getMinutes().toString().padStart(2, "0");
    if (full) return d.toLocaleString();
    return `${h}:${m}`;
}

/* ============================================================= PANE HEADER */
function PaneHeader(props:{pane:Pane;updatePane:(id:string,p:Partial<Pane>)=>void;showChannelNames:boolean;active:boolean;onPickChannel:(chId:string,gId:string|null)=>void}) {
    const{pane}=props;
    const channel=pane.channelId?ChannelStore.getChannel(pane.channelId):null;
    const label = pane.label || (props.showChannelNames && channel ? "#"+((channel as any).name||"…") : "Select channel");
    return React.createElement("div",{style:{display:"flex",alignItems:"center",gap:3,padding:"4px 8px",background:"var(--rx-header)",borderBottom:`2px solid ${props.active?pane.accent:"transparent"}`,flexShrink:0,minHeight:32}},
        React.createElement("button",{onClick:(e:any)=>{e.stopPropagation();props.onPickChannel(pane.id)},style:{background:"transparent",border:"none",color:"var(--rx-text2)",cursor:"pointer",fontSize:12,padding:"2px 5px",borderRadius:3}},"#"),
        React.createElement("span",{style:{flex:1,fontSize:13,fontWeight:600,color:"var(--rx-text)",cursor:"text",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",minWidth:0}},label),
        React.createElement("button",{onClick:()=>{const n:Record<Density,Density>={compact:"cozy",cozy:"spacious",spacious:"compact"};props.updatePane(pane.id,{density:n[pane.density]})},style:{background:"transparent",border:"none",color:"var(--rx-text2)",cursor:"pointer",fontSize:12,padding:"2px 5px",borderRadius:3}},[pane.density]),
    );
}

/* ============================================================= PANE BODY */
function PaneBody(props:{pane:Pane;updatePane:(id:string,p:Partial<Pane>)=>void;mentionOnReply:boolean;flashOnMessage:boolean;showReactions:boolean;fullTimestamps:boolean;soundNotifications:boolean;chime:(()=>void)|null;isActive:boolean}) {
    const{pane}=props;
    const[msgs,setMsgs]=React.useState<any[]>([]);
    const feedRef=React.useRef<HTMLDivElement>(null!);

    React.useEffect(()=>{
        if(!pane.channelId){setMsgs([]);return;}
        try{const m=MessageStore.getMessages(pane.channelId) as any;const a=m?.toArray?.()??[];if(a.length>0){a.reverse();setMsgs(a);return}}catch{}
        (async()=>{
            try{
                const res=await RestAPI.get({url:`/channels/${pane.channelId}/messages?limit=50`});
                const arr=(res as any).body??res??[];
                const msgs2=Array.isArray(arr)?arr:[];
                msgs2.reverse();
                setMsgs(msgs2);
            }catch{setMsgs([]); }
        })();
    },[pane.channelId]);

    React.useEffect(()=>{
        if(msgs.length===0)return;
        const el=feedRef.current;if(!el)return;
        requestAnimationFrame(()=>{el.scrollTop=el.scrollHeight});
    },[msgs.length]);

    React.useEffect(()=>{if(!pane.channelId)return;const chId=pane.channelId;
        const onCreate=(payload:any)=>{if(payload.channelId!==chId)return;setMsgs((prev:any[])=>{const incoming=payload.message;if(prev.some((m:any)=>m.id===incoming.id))return prev;return[...prev,incoming]});};
        const onDelete=(payload:any)=>{if(payload.channelId===chId)setMsgs((p:any[])=>p.filter((m:any)=>m.id!==payload.id))};
        const onUpdate=(payload:any)=>{if(payload.channelId===chId)setMsgs((p:any[])=>p.map((m:any)=>m.id===payload.message.id?{...m,...payload.message}:m))};
        FluxDispatcher.subscribe("MESSAGE_CREATE",onCreate);FluxDispatcher.subscribe("MESSAGE_DELETE",onDelete);FluxDispatcher.subscribe("MESSAGE_UPDATE",onUpdate);
        return()=>{FluxDispatcher.unsubscribe("MESSAGE_CREATE",onCreate);FluxDispatcher.unsubscribe("MESSAGE_DELETE",onDelete);FluxDispatcher.unsubscribe("MESSAGE_UPDATE",onUpdate)};
    },[pane.channelId,pane.id]);

    const msgEls = msgs.map((m:any)=>{
        const author=m.author??{};
        return React.createElement("div",{key:m.id,style:{padding:"6px 12px",borderBottom:"1px solid var(--rx-border)",background:"transparent"}},
            React.createElement("div",{style:{display:"flex",alignItems:"baseline",gap:8,marginBottom:2}},
                React.createElement("strong",{style:{color:"var(--rx-accent)",fontSize:13}}),author.globalName??author.username?? "Unknown",
                React.createElement("span",{style:{color:"var(--rx-text2)",fontSize:11}},formatTimestamp(m.timestamp,props.fullTimestamps)),
            ),
            React.createElement("div",{style:{fontSize:14,whiteSpace:"pre-wrap",wordBreak:"break-word",color:"var(--rx-text)"}},m.content),
        );
    });

    if(!pane.channelId)return React.createElement("div",{style:{flex:1,display:"flex",alignItems:"center",justifyContent:"center",color:"var(--rx-text2)",fontSize:14}},"Click # to select a channel");
    return React.createElement("div",{style:{flex:1,display:"flex",flexDirection:"column",minHeight:0}},
        React.createElement("div",{ref:feedRef,style:{flex:1,overflowY:"auto",overflowX:"hidden",padding:"4px 0"}},...msgEls),
        React.createElement("div",{style:{position:"sticky",bottom:0,zIndex:5,padding:"6px 8px",background:"var(--rx-bg3)",borderTop:"1px solid var(--rx-border)",display:"flex",gap:6,alignItems:"flex-end",flexShrink:0}},
            React.createElement("textarea",{placeholder:"Message...",rows:2,style:{flex:1,background:"var(--input-background)",border:"1px solid var(--rx-border)",borderRadius:4,color:"var(--rx-text)",padding:"6px 8px",fontSize:13,resize:"none",minWidth:0}}),
            React.createElement("button",{onClick:()=>{},style:{background:"var(--rx-accent)",border:"1px solid var(--rx-border)",borderRadius:4,color:"#fff",padding:"6px 12px",cursor:"pointer",fontSize:13,fontWeight:600}},"Send"),
        )
    );
}

/* ============================================================= LAYOUT CONTAINER */
function LayoutContainer(props:{layout:LayoutMode;panes:Pane[];activePaneId:string|null;setActivePane:(id:string|null)=>void;updatePane:(id:string,p:Partial<Pane>)=>void;showChannelNames:boolean;mentionOnReply:boolean;flashOnMessage:boolean;showReactions:boolean;fullTimestamps:boolean;soundNotifications:boolean;chime:(()=>void)|null;onPickChannel:(chId:string,gId:string|null)=>void}) {
    const isGrid=props.layout.startsWith("1x")||props.layout.startsWith("2x");
    const isStacked=props.layout==="stacked";
    return React.createElement("div",{style:{flex:1,display:"flex",flexDirection:isStacked?"column":"row",flexWrap:isGrid||isStacked?"wrap":"nowrap",alignContent:"flex-start",alignItems:isGrid?"stretch":"flex-start",overflowX:"hidden",gap:6,padding:6,minHeight:0}},
        ...props.panes.map((pane,idx)=>{
            const cols = isGrid ? getGridColCount(props.layout)! : 1;
            const ps:React.CSSProperties={display:"flex",flexDirection:"column",background:"var(--rx-bg2)",border:"1px solid var(--rx-border)",borderRadius:8,overflow:"hidden",boxSizing:"border-box",minWidth:cols>=4?180:cols>=3?220:260,minHeight:160};
            if(isGrid){ps.width=`calc(${100/cols}% - ${6-6/cols}px)`; if(getGridRows(props.layout)===1)ps.flex="1 1 auto"; else ps.height=`calc(50% - 3px)`; }
            else if(props.layout==="focus")ps.flex=idx===0?"65 1 0":"35 1 0";
            else if(isStacked){ps.flex="0 0 auto";ps.width="100%";ps.maxHeight="50vh"}
            else ps.flex="0 0 auto";
            if(pane.flash)ps.animation="rxFlash 0.6s ease-out";
            return React.createElement("div",{key:pane.id,style:ps,onClick:()=>props.setActivePane(pane.id)},
                React.createElement(PaneHeader,{pane,updatePane:props.updatePane,showChannelNames:props.showChannelNames,active:props.activePaneId===pane.id,onPickChannel:props.onPickChannel}),
                React.createElement(PaneBody,{pane,updatePane:props.updatePane,mentionOnReply:props.mentionOnReply,flashOnMessage:props.flashOnMessage,showReactions:props.showReactions,fullTimestamps:props.fullTimestamps,soundNotifications:props.soundNotifications,chime:props.chime,isActive:props.activePaneId===pane.id}),
            );
        }),
    );
}

/* ============================================================= VOICE SIDEBAR */
function VoiceSidebarPanel(props:{activeChannelId:string|null;activeGuildId:string|null}) {
    return React.createElement("div",{style:{width:220,minWidth:220,background:"var(--rx-bg2)",borderRight:"1px solid var(--rx-border)",display:"flex",flexDirection:"column",overflow:"hidden"}},
        React.createElement("div",{style:{padding:"6px 0",background:"var(--rx-header)",borderBottom:"1px solid var(--rx-border)"}},
            React.createElement("div",{style:{fontWeight:600,fontSize:13,padding:"0 8px",color:"var(--rx-text)"}},"🔊 Voice / Members"),
        ),
        React.createElement("div",{style:{flex:1,overflowY:"auto",padding:"4px 0"}},
            React.createElement("div",{style:{padding:"4px 8px",fontSize:13,color:"var(--rx-text2)"}},"Not in a voice channel"),
        ),
    );
}

/* ============================================================= CHANNEL SELECTOR (MODAL PICKER) */
function ChannelSelector(props:{currentChannelId:string|null;onSelect:(chId:string,gId:string|null)=>void;onClose:()=>void}) {
    const[q,setQ]=React.useState("");
    const[items,setItems]=React.useState<any[]>([]);

    React.useEffect(()=>{
        log("ChannelSelector: building channel list, q=\"" + q + "\"");
        let guilds = [];
        try { guilds = GuildStore.getGuilds ? Object.values(GuildStore.getGuilds()) : []; } catch(e) { log("ChannelSelector: getGuilds error: " + String(e)); }
        log("ChannelSelector: guilds found: " + guilds.length);
        const list:any[] = [];
        for (const g of guilds) {
            const gId = g.id;
            try {
                const sel = GuildChannelStore.getSelectableChannels?.(gId) || [];
                for (const entry of sel) {
                    const ch = entry.channel || entry;
                    if (ch.type === 0 || ch.type === 5) {
                        list.push({ id: ch.id, name: ch.name, guildId: gId, guildName: g.name });
                    }
                }
            } catch(e) { log("ChannelSelector: guild " + gId + " error: " + String(e)); }
        }
        try {
            const dms = ChannelStore.getSortedPrivateChannels?.() || [];
            for (const c of dms) {
                if (c.type === 1 || c.type === 3) {
                    list.push({ id: c.id, name: c.name || "Direct Message", guildId: "", guildName: "Direct Messages" });
                }
            }
        } catch(e) { log("ChannelSelector: DMs error: " + String(e)); }
        const query = q.toLowerCase();
        const filtered = list.filter(i => i.name.toLowerCase().includes(query) || i.guildName.toLowerCase().includes(query));
        log("ChannelSelector: total channels: " + list.length + ", filtered: " + filtered.length);
        setItems(filtered.slice(0, 80));
    },[q]);

    return React.createElement("div",{style:{position:"fixed",inset:0,zIndex:1020,background:"rgba(0,0,0,0.6)",display:"flex",alignItems:"center",justifyContent:"center"},onClick:(e:any)=>{if(e.currentTarget===e.target)props.onClose()}},
        React.createElement("div",{style:{width:440,maxWidth:"90vw",maxHeight:"80vh",background:"var(--modal-background,#2b2d31)",border:"1px solid var(--border,#3f4147)",borderRadius:8,display:"flex",flexDirection:"column",overflow:"hidden",color:"var(--text,#dbdee1)"}},
            React.createElement("div",{style:{display:"flex",alignItems:"center",gap:8,padding:"12px 16px",background:"var(--header,#2b2d31)",borderBottom:"1px solid var(--border,#3f4147)"}},
                React.createElement("span",{style:{fontWeight:600,fontSize:14}},"Select Channel"),
                React.createElement("button",{onClick:props.onClose,style:{background:"transparent",border:"none",color:"var(--text-secondary,#949ba4)",cursor:"pointer",padding:"4px 8px",fontSize:16}},"✕"),
            ),
            React.createElement("div",{style:{padding:"8px 16px"}},
                React.createElement("input",{type:"text",placeholder:"Search channels…",autoFocus:true,value:q,onChange:(e:any)=>setQ(e.target.value),style:{width:"100%",background:"var(--input-background,#40444b)",border:"1px solid var(--border,#3f4147)",borderRadius:4,color:"var(--text,#dbdee1)",padding:"6px 10px",fontSize:13,boxSizing:"border-box"}}),
            ),
            React.createElement("div",{style:{flex:1,overflowY:"auto",padding:"0 8px 8px"}},
                ...items.map(item=>React.createElement("div",{key:item.id,style:{display:"flex",alignItems:"center",gap:8,padding:"6px 10px",borderRadius:4,cursor:"pointer",background:item.id===props.currentChannelId?"var(--background-modifier-selected,#3f4147)":"transparent"},onClick:()=>{props.onSelect(item.id,item.guildId);props.onClose()}},
                    React.createElement("span",{style:{color:"var(--text-secondary,#949ba4)",fontSize:12}}),item.guildId ? "#" : "✉",
                    React.createElement("span",{style:{flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",minWidth:0}},item.name),
                    React.createElement("span",{style:{fontSize:11,color:"var(--text-muted,#6e7483)",marginLeft:"auto",whiteSpace:"nowrap"}},item.guildName),
                )),
            ),
        ),
    );
}

/* ============================================================= OVERLAY APP (ROOT COMPONENT) */
function OverlayApp(props:{theme:ThemeName;defaultLayout:LayoutMode;defaultPaneCount:number;showChannelNames:boolean;mentionOnReply:boolean;flashOnMessage:boolean;showReactions:boolean;fullTimestamps:boolean;soundNotifications:boolean;chime:(()=>void)|null;onClose:()=>void;onPickChannel:(chId:string,gId:string|null)=>void}) {
    const [session,setSession]=React.useState<SessionState>(()=>({
        layout:props.defaultLayout,
        panes:Array.from({length:props.defaultPaneCount},()=>({
            id:makePaneId(),channelId:null,guildId:null,label:"",accent:ACCENT_COLORS[0],density:"cozy",pinned:false,muted:false,unreadCount:0,flash:false,history:[],historyIdx:-1,
        })),
        activePaneId:null,
        pickerOpen:false,
        pickerPaneId:null,
    }));
    const[loaded,setLoaded]=React.useState(false);

    React.useEffect(()=>{
        if(loaded)return;
        log("app: restoring session from DataStore");
        DataStore.get("RageX_lastSession").then((saved:any)=>{
            if(saved && saved.panes){
                log("app: found saved session with "+saved.panes.length+" panes");
                setSession(prev=>({
                    ...prev,
                    layout:saved.layout ?? prev.layout,
                    panes:prev.panes.map((p,i)=>{
                        const sp=saved.panes?.[i];
                        if(sp && sp.channelId){
                            return {...p,channelId:sp.channelId,guildId:sp.guildId ?? null,label:sp.label ?? "",accent:sp.accent ?? p.accent,density:sp.density ?? p.density};
                        }
                        return p;
                    }),
                }));
            }
            setLoaded(true);
        }).catch(()=>setLoaded(true));
    },[loaded]);

    React.useEffect(()=>{
        return ()=>{
            const toSave={
                layout:session.layout,
                panes:session.panes.map(p=>({channelId:p.channelId,guildId:p.guildId,label:p.label,accent:p.accent,density:p.density})),
            };
            DataStore.set("RageX_lastSession",toSave).catch(()=>{});
        };
    },[session]);

    function updatePane(id:string,patch:Partial<Pane>){setSession(s=>({...s,panes:s.panes.map(p=>p.id===id?{...p,...patch}:p)}));}
    function navigatePane(id:string,ch:string,g:string|null){setSession(s=>({...s,panes:s.panes.map(p=>{if(p.id!==id)return p;return{...p,channelId:ch,guildId:g}})}));}
    function changeLayout(l:LayoutMode){setSession(s=>({...s,layout:l}));}
    function openPicker(paneId:string){setSession(s=>({...s,pickerOpen:true,pickerPaneId:paneId}));}
    function closePicker(){setSession(s=>({...s,pickerOpen:false,pickerPaneId:null}));}
    function selectChannelFromPicker(chId:string,gId:string|null){const pane=session.panes.find(p=>p.id===session.pickerPaneId);if(!pane)return;const hist=[...(pane as any).history.slice(0,(pane as any).historyIdx+1),chId].slice(-8);updatePane(pane.id,{channelId:chId,guildId:gId,history:hist,historyIdx:hist.length-1});closePicker();}

    React.useEffect(()=>{
        const theme=(settings.store?.theme as ThemeName)??"discord";
        if(theme!=="discord")document.body.setAttribute("data-theme",theme);else document.body.removeAttribute("data-theme");
    });

    return React.createElement("div",{"data-theme":props.theme!=="discord"?props.theme:null,style:{position:"relative",inset:0,background:"var(--rx-bg,#1e1f22)",display:"flex",flexDirection:"column",height:"100%",width:"100%",zIndex:10000,color:"var(--rx-text)",fontFamily:"var(--font-primary)"},onClick:(e:any)=>{if(e.currentTarget===e.target)props.onClose()}},
        React.createElement("div",{style:{display:"flex",alignItems:"center",gap:4,padding:"6px 10px",background:"var(--rx-header)",borderBottom:"1px solid var(--rx-border)",flexShrink:0}},
            React.createElement("span",{style:{fontSize:11,color:"var(--rx-text2)"}},"Layout:"),
            ["1x1","1x2","2x2","focus","stacked"].map(l=>React.createElement("button",{key:l,onClick:()=>changeLayout(l as LayoutMode),style:{background:session.layout===l?"var(--rx-accent)":"transparent",border:"1px solid var(--rx-border)",borderRadius:4,color:session.layout===l?"#fff":"var(--rx-text2)",padding:"2px 6px",cursor:"pointer",fontSize:12}},l.replace("x","×"))),
            React.createElement("div",{style:{flex:1}}),
            React.createElement("button",{onClick:props.onClose,style:{background:"transparent",border:"1px solid var(--rx-border)",borderRadius:4,color:"#f44336",padding:"4px 8px",cursor:"pointer",fontSize:14,fontWeight:700}},"✕"),
        ),
        React.createElement("div",{style:{flex:1,display:"flex",overflow:"hidden"}},
            React.createElement(VoiceSidebarPanel,{activeChannelId:session.panes.find(p=>p.id===session.activePaneId)?.channelId??null,activeGuildId:session.panes.find(p=>p.id===session.activePaneId)?.guildId??null}),
            React.createElement(LayoutContainer,{layout:session.layout,panes:session.panes,activePaneId:session.activePaneId,setActivePane:(id)=>setSession(s=>({...s,activePaneId:id})),updatePane,showChannelNames:props.showChannelNames,mentionOnReply:props.mentionOnReply,flashOnMessage:props.flashOnMessage,showReactions:props.showReactions,fullTimestamps:props.fullTimestamps,soundNotifications:props.soundNotifications,chime:props.chime,onPickChannel:(paneId:string)=>openPicker(paneId)}),
        ),
        session.pickerOpen && React.createElement(ChannelSelector,{currentChannelId:session.panes.find(p=>p.id===session.pickerPaneId)?.channelId??null,onSelect:selectChannelFromPicker,onClose:closePicker}),
    );
}

/* ============================================================= SERVER LIST BUTTON */
function ServerListButton({ onClick }: { onClick: () => void }) {
    return React.createElement("div", {
        onClick,
        style: { width:48,height:48,borderRadius:"50%",background:"var(--background-tertiary)",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",transition:"border-radius 0.15s,background 0.15s",marginBottom:8,position:"relative",flexShrink:0 },
        onMouseEnter: (e: any) => { e.currentTarget.style.borderRadius="35%"; e.currentTarget.style.background="var(--brand-500)"; },
        onMouseLeave: (e: any) => { e.currentTarget.style.borderRadius="50%"; e.currentTarget.style.background="var(--background-tertiary)"; },
    }, React.createElement("span", { style:{fontSize:22,color:"var(--interactive-normal)"} }, "⚡"));
}

/* ============================================================= SEPARATE WINDOW (via native IPC) */
function openSeparateWindow() {
    log("openSeparateWindow: start");
    const pluginSettings = settings.store as any;
    const config = {
        theme: (pluginSettings?.theme as ThemeName) ?? "discord",
        defaultLayout: (pluginSettings?.defaultLayout as LayoutMode) ?? "2x2",
        defaultPaneCount: pluginSettings?.defaultPaneCount ?? 4,
        showChannelNames: pluginSettings?.showChannelNames ?? true,
        mentionOnReply: pluginSettings?.mentionOnReply ?? true,
        flashOnMessage: pluginSettings?.flashOnMessage ?? true,
        showReactions: pluginSettings?.showReactions ?? true,
        fullTimestamps: pluginSettings?.fullTimestamps ?? false,
        soundNotifications: pluginSettings?.soundNotifications ?? false,
        libreTranslateUrl: pluginSettings?.libreTranslateUrl ?? "http://localhost:5000",
    };

    /* Debug: inspect VencordNative availability */
    const vn = (window as any).VencordNative;
    log("openSeparateWindow: VencordNative = " + (vn ? typeof vn : "undefined"));
    if (vn && vn.pluginHelpers) {
        try { log("openSeparateWindow: pluginHelpers keys = " + Object.keys(vn.pluginHelpers).join(", ")); } catch {}
        if (vn.pluginHelpers.RageXMultiTab) {
            try { log("openSeparateWindow: RageXMultiTab keys = " + Object.keys(vn.pluginHelpers.RageXMultiTab).join(", ")); } catch {}
        }
    }

    if (Native?.openRagexWindow) {
        log("openSeparateWindow: calling Native.openRagexWindow");
        Native.openRagexWindow(config).then((result: any) => {
            log("openSeparateWindow: native result = " + JSON.stringify(result));
        }).catch((error: any) => {
            log("openSeparateWindow: native error, falling back to side panel: " + String(error));
            openPanel();
        });
        return;
    }

    log("openSeparateWindow: Native.openRagexWindow not available, opening side panel");
    openPanel();
}

/* Inline keyboard shortcut handler (Ctrl+Shift+G) */
function registerShortcut(callback: () => void) {
    const onKey = (e: KeyboardEvent) => {
        if (e.code !== "KeyG" || !e.ctrlKey || !e.shiftKey || e.repeat) return;
        e.preventDefault();
        callback();
    };
    return onKey;
}

function toggleOverlay() {
    log("toggleOverlay: called, panelOpen=" + panelOpen);
    if (panelOpen && panelEl) {
        log("toggleOverlay: closing panel");
        closePanel();
        return;
    }
    openSeparateWindow();
}

/* ============================================================= SIDE PANEL (LEGACY, UNUSED) */
function createPanel() {
    log("createPanel: start");
    if (panelEl) return panelEl;
    const el = document.createElement("div");
    el.id = "ragex-multitab-panel";
    el.style.cssText = "position:fixed;right:0;top:0;bottom:0;width:0;z-index:9999;pointer-events:none;overflow:hidden;transition:width 0.2s;";
    document.body.appendChild(el);
    panelEl = el;
    panelRoot = createRoot(el);
    log("createPanel: element + React root created");
    return el;
}

function openPanel() {
    log("openPanel: start");
    if (!panelEl) { log("openPanel: creating panel first"); createPanel(); }
    if (!panelEl || !panelRoot) { log("openPanel: FAILED"); return; }
    const theme = (settings.store?.theme as ThemeName) ?? "discord";
    log("openPanel: theme=" + theme);
    if (theme !== "discord") panelEl.setAttribute("data-theme", theme);
    else panelEl.removeAttribute("data-theme");
    panelOpen = true;
    panelEl.style.pointerEvents = "auto";
    panelEl.style.width = "420px";
    log("openPanel: panel opened, width=420px");
    log("openPanel: rendering full UI");
    panelRoot.render(React.createElement(OverlayApp,{
        theme,
        defaultLayout:(settings.store as any)?.defaultLayout ?? "2x2",
        defaultPaneCount:(settings.store as any)?.defaultPaneCount ?? 4,
        showChannelNames:(settings.store as any)?.showChannelNames ?? true,
        mentionOnReply:(settings.store as any)?.mentionOnReply ?? true,
        flashOnMessage:(settings.store as any)?.flashOnMessage ?? true,
        showReactions:(settings.store as any)?.showReactions ?? true,
        fullTimestamps:(settings.store as any)?.fullTimestamps ?? false,
        soundNotifications:(settings.store as any)?.soundNotifications ?? false,
        chime:null,
        onClose:closePanel,
        onPickChannel:(chId:string,gId:string|null)=>{log("pickChannel: "+chId+" "+gId);},
    }));
    log("openPanel: full UI rendered");
}

function closePanel() {
    log("closePanel: start");
    if (!panelEl || !panelRoot) return;
    panelOpen = false;
    panelEl.style.pointerEvents = "none";
    panelEl.style.width = "0";
    panelRoot.render(React.createElement("div"));
    log("closePanel: panel closed");
}

/* ============================================================= PLUGIN */
export default definePlugin({
    name: "RageXMultiTab",
    description: "RageX Multi-Tab — separate window mode. Ctrl+Shift+G to open.",
    authors: [{ name: "RageX", id: 0n }],
    settings,

    start() {
        log("start: entering");
        try {
            log("start: registering keydown listener");
            const onKey = registerShortcut(() => toggleOverlay());
            document.addEventListener("keydown", onKey, true);
            (this as any)._onKey = onKey;
            log("start: keydown listener registered");

            log("start: injecting CSS");
            baseCss = `
            #ragex-multitab-overlay {
                --rx-bg: #1e1f22; --rx-bg2: #2b2d31; --rx-bg3: #383a40;
                --rx-text: #dbdee1; --rx-text2: #949ba4; --rx-accent: #5865f2;
                --rx-border: #3f4147; --rx-header: #2b2d31;
                font-family: var(--font-primary, 'Whitney', sans-serif);
            }
            #ragex-multitab-overlay[data-theme="midnight"] { ${THEME_CSS.midnight} }
            #ragex-multitab-overlay[data-theme="nord"] { ${THEME_CSS.nord} }
            #ragex-multitab-panel {
                --rx-bg: #1e1f22; --rx-bg2: #2b2d31; --rx-bg3: #383a40;
                --rx-text: #dbdee1; --rx-text2: #949ba4; --rx-accent: #5865f2;
                --rx-border: #3f4147; --rx-header: #2b2d31;
                font-family: var(--font-primary, 'Whitney', sans-serif);
            }
            #ragex-multitab-panel[data-theme="midnight"] { ${THEME_CSS.midnight} }
            #ragex-multitab-panel[data-theme="nord"] { ${THEME_CSS.nord} }
            `;
            styleEl = document.createElement("style");
            styleEl.textContent = baseCss;
            document.head.appendChild(styleEl);
            log("start: CSS injected");

            /* Register ⚡ server list button (may not show if ServerListAPI patches don't match Discord build) */
            try {
                serverBtn = () => React.createElement(ServerListButton, { onClick: () => toggleOverlay() });
                addServerListElement(ServerListRenderPosition.Above, serverBtn);
                log("start: server list button registered");
            } catch (e) {
                log("start: server list button registration skipped: " + String(e));
            }
        } catch (e) { log("start: ERROR " + String(e)); }
    },

    stop() {
        log("stop: entering");
        try { document.removeEventListener("keydown", (this as any)._onKey, true); } catch {}
        if (panelEl && panelRoot) { panelRoot.unmount(); }
        if (panelEl) { panelEl.remove(); panelEl = null; panelRoot = null; }
        if (styleEl) { styleEl.remove(); styleEl = null; }
        try { removeServerListElement(ServerListRenderPosition.Above, serverBtn); } catch {}
        serverBtn = null;
        log("stop: complete");
    },
});
