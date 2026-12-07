/*
 * RageX Multi-Tab: isolated Electron window and validated data bridge.
 */

import { BrowserWindow, ipcMain } from "electron";

interface RageXConfig {
    theme: "discord" | "midnight" | "nord";
    defaultLayout: "1x1" | "1x2" | "2x2" | "focus" | "stacked";
    defaultPaneCount: number;
}

let ragexWindow: BrowserWindow | null = null;
let discordWebContents: Electron.WebContents | null = null;
let ipcHandlersRegistered = false;
const allowedWindowContents = new Set<Electron.WebContents>();
const CHANNEL_ID = /^\d{17,20}$/;
const SESSION_KEY = "RageX_lastSession";

function authorizeWindow(event: Electron.IpcMainInvokeEvent) {
    if (!allowedWindowContents.has(event.sender)) throw new Error("Unauthorized RageX window");
    if (!discordWebContents || discordWebContents.isDestroyed()) throw new Error("Discord renderer is unavailable");
    return discordWebContents;
}

function validateChannelId(channelId: unknown): asserts channelId is string {
    if (typeof channelId !== "string" || !CHANNEL_ID.test(channelId)) throw new Error("Invalid channel ID");
}

function runInDiscord<T>(event: Electron.IpcMainInvokeEvent, script: string): Promise<T> {
    return authorizeWindow(event).executeJavaScript(script) as Promise<T>;
}

function registerIpcHandlers() {
    if (ipcHandlersRegistered) return;
    ipcHandlersRegistered = true;

    ipcMain.handle("ragex:getChannels", event => runInDiscord(event, `(() => {
        // Try multiple ways to find Discord's webpack chunks
        let chunks = null;
        const chunkVars = ["webpackChunkdiscord_app", "webpackChunkdiscord", "__webpack_chunk__discord_app"];
        for (const v of chunkVars) {
            if (window[v] && Array.isArray(window[v])) { chunks = window[v]; break; }
        }
        console.log("[RageX] Found chunks via:", chunkVars.find(v => window[v] && Array.isArray(window[v])) || "none", "chunk count:", chunks.length);
        if (!chunks) return { error: "No webpack chunks found on window", guilds: [], channels: {}, dms: [] };

        let GuildStore = null, ChannelStore = null, UserStore = null;
        for (const chunk of chunks) {
            if (!chunk || !Array.isArray(chunk)) continue;
            const mods = chunk[1] || {};
            for (const modId of Object.keys(mods)) {
                const mod = mods[modId];
                if (!mod || typeof mod !== 'object') continue;
                try {
                    const m = { exports: {} };
                    if (typeof mod === 'function') mod(m, m.exports, () => null);
                    else if (mod.exports) m.exports = mod.exports;
                    const exp = m.exports;
                    const target = exp.default ?? exp;
                    if (target && typeof target.getGuildsArray === 'function' && !GuildStore) GuildStore = target;
                    if (target && typeof target.getChannel === 'function' && !ChannelStore) ChannelStore = target;
                    if (target && typeof target.getUser === 'function' && !UserStore) UserStore = target;
                } catch {}
            }
            if (GuildStore && ChannelStore && UserStore) break;
        }
        console.log("[RageX] Stores found: GuildStore=", !!GuildStore, "ChannelStore=", !!ChannelStore, "UserStore=", !!UserStore);
        if (!GuildStore || !ChannelStore) return { error: "Stores not found in chunks", guilds: [], channels: {}, dms: [] };

        const guilds = GuildStore.getGuildsArray().map(g => ({ id: g.id, name: g.name }));
        console.log("[RageX] Guilds found:", guilds.length);
        const channels = {};
        for (const guild of guilds) {
            channels[guild.id] = Object.values(ChannelStore.getMutableGuildChannelsForGuild(guild.id) || {})
                .filter(c => [0, 5, 15, 16].includes(c.type))
                .map(c => ({ id: c.id, name: c.name, type: c.type, guildId: c.guild_id }));
        }
        const dms = ChannelStore.getSortedPrivateChannels?.().map(c => ({
            id: c.id,
            name: c.name || (c.recipients || []).map(id => UserStore?.getUser?.(id)?.globalName || UserStore?.getUser?.(id)?.username).filter(Boolean).join(", ") || "Direct Message",
            type: c.type,
            guildId: null
        })) || [];
        return { guilds, channels, dms };
    })()`));

    ipcMain.handle("ragex:getMessages", (event, channelId: unknown) => {
        validateChannelId(channelId);
        return runInDiscord(event, `(async () => {
            const chunks = window.webpackChunkdiscord_app || [];
            let MessageStore = null, RestAPI = null;
            for (const chunk of chunks) {
                if (!chunk || !Array.isArray(chunk)) continue;
                const mods = chunk[1] || {};
                for (const modId of Object.keys(mods)) {
                    const mod = mods[modId];
                    if (!mod || typeof mod !== 'object') continue;
                    try {
                        const m = { exports: {} };
                        if (typeof mod === 'function') mod(m, m.exports, () => null);
                        else if (mod.exports) m.exports = mod.exports;
                        const exp = m.exports;
                        const target = exp.default ?? exp;
                        if (target && typeof target.getMessages === 'function' && !MessageStore) MessageStore = target;
                        if (target && typeof target.get === 'function' && target.name === 'RestAPI' && !RestAPI) RestAPI = target;
                    } catch {}
                }
                if (MessageStore) break;
            }
            if (!MessageStore) return [];
             let messages = MessageStore.getMessages(${JSON.stringify(channelId)})?._array || [];
            if (!messages.length && RestAPI) {
                try {
                    const response = await RestAPI.get({ url: "/channels/" + ${JSON.stringify(channelId)} + "/messages?limit=75" });
                    messages = response.body || response || [];
                } catch {}
            }
            return (Array.isArray(messages) ? messages : []).slice(-75).map(m => ({
                id: m.id,
                channelId: m.channel_id || ${JSON.stringify(channelId)},
                content: m.content || "",
                timestamp: m.timestamp,
                author: { id: m.author?.id, name: m.author?.globalName || m.author?.username || "Unknown" }
            }));
        })()`);
    });

    ipcMain.handle("ragex:sendMessage", (event, channelId: unknown, content: unknown) => {
        validateChannelId(channelId);
        if (typeof content !== "string" || !content.trim()) throw new Error("Message cannot be empty");
        if (content.length > 2000) throw new Error("Message exceeds Discord's 2000 character limit");
        return runInDiscord(event, `(() => {
            const chunks = window.webpackChunkdiscord_app || [];
            let MessageActions = null;
            for (const chunk of chunks) {
                if (!chunk || !Array.isArray(chunk)) continue;
                const mods = chunk[1] || {};
                for (const modId of Object.keys(mods)) {
                    const mod = mods[modId];
                    if (!mod || typeof mod !== 'object') continue;
                    try {
                        const m = { exports: {} };
                        if (typeof mod === 'function') mod(m, m.exports, () => null);
                        else if (mod.exports) m.exports = mod.exports;
                        const exp = m.exports;
                        const target = exp.default ?? exp;
                        if (target && typeof target.sendMessage === 'function') { MessageActions = target; break; }
                    } catch {}
                }
                if (MessageActions) break;
            }
            if (!MessageActions) throw new Error("MessageActions not found");
            return MessageActions.sendMessage(${JSON.stringify(channelId)}, { content: ${JSON.stringify(content.trim())} });
        })()`);
    });

    ipcMain.handle("ragex:loadSession", event => runInDiscord(event, `Vencord.Api.DataStore.get(${JSON.stringify(SESSION_KEY)})`));
    ipcMain.handle("ragex:saveSession", (event, session: unknown) => {
        if (!session || typeof session !== "object" || Array.isArray(session)) throw new Error("Invalid session");
        return runInDiscord(event, `Vencord.Api.DataStore.set(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(session)})`);
    });
}

function createWindowHtml(config: RageXConfig) {
    const safeConfig = JSON.stringify(config).replace(/</g, "\\u003c");
    const script = String.raw`
(() => {
    const config = ${safeConfig};
    const themeVars = {
        discord: "--bg:#1e1f22;--panel:#2b2d31;--panel2:#383a40;--text:#dbdee1;--muted:#949ba4;--accent:#5865f2;--border:#3f4147",
        midnight: "--bg:#0a0a14;--panel:#12122a;--panel2:#1a1a3e;--text:#e0e0ff;--muted:#9999cc;--accent:#7c3aed;--border:#2a2a4a",
        nord: "--bg:#2e3440;--panel:#3b4252;--panel2:#434c5e;--text:#eceff4;--muted:#d8dee9;--accent:#88c0d0;--border:#4c566a"
    };
    const api = {
        getChannels: () => require("electron").ipcRenderer.invoke("ragex:getChannels"),
        getMessages: id => require("electron").ipcRenderer.invoke("ragex:getMessages", id),
        sendMessage: (id, text) => require("electron").ipcRenderer.invoke("ragex:sendMessage", id, text),
        loadSession: () => require("electron").ipcRenderer.invoke("ragex:loadSession"),
        saveSession: session => require("electron").ipcRenderer.invoke("ragex:saveSession", session)
    };
    const layouts = { "1x1": 1, "1x2": 2, "2x2": 4, focus: 3, stacked: 4 };
    const state = { theme: config.theme, layout: config.defaultLayout, panes: [], guilds: [], channels: {}, dms: [], guildId: null, pickerPaneId: null, timer: 0 };
    const root = document.getElementById("ragex-root");
    const makePane = () => ({ id: "rx_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8), channelId: null, guildId: null, channelName: "", messages: [] });
    const esc = value => String(value ?? "").replace(/[&<>"']/g, c => c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === "\"" ? "&quot;" : "&#39;");

    function showError(error) {
        const element = document.getElementById("rx-error");
        if (!element) return;
        element.textContent = String(error?.message || error || "Unknown error");
        element.hidden = false;
        clearTimeout(showError.timer);
        showError.timer = setTimeout(() => { element.hidden = true; }, 5000);
    }

    function saveSession() {
        clearTimeout(state.timer);
        state.timer = setTimeout(() => api.saveSession({
            version: 1,
            theme: state.theme,
            layout: state.layout,
            panes: state.panes.map(({ id, channelId, guildId, channelName }) => ({ id, channelId, guildId, channelName }))
        }).catch(showError), 250);
    }

    function applyTheme(theme) {
        state.theme = themeVars[theme] ? theme : "discord";
        document.documentElement.dataset.theme = state.theme;
        document.documentElement.style.cssText = themeVars[state.theme];
    }

    function setLayout(layout) {
        state.layout = layout;
        const count = layouts[layout];
        while (state.panes.length < count) state.panes.push(makePane());
        state.panes.length = count;
        if (!state.panes.some(pane => pane.id === state.pickerPaneId)) state.pickerPaneId = state.panes[0]?.id ?? null;
        saveSession();
        render();
    }

    async function loadMessages(pane) {
        if (!pane.channelId) { pane.messages = []; return; }
        try { pane.messages = await api.getMessages(pane.channelId) || []; }
        catch (error) { showError(error); }
    }

    async function selectChannel(channel) {
        console.log("[RageX] selectChannel called:", channel ? channel.id : "null", "pickerPaneId=", state.pickerPaneId);
        const pane = state.panes.find(item => item.id === state.pickerPaneId) || state.panes[0];
        if (!pane || !channel) { console.log("[RageX] selectChannel: no pane or channel"); return; }
        pane.channelId = channel.id;
        pane.guildId = channel.guildId || null;
        pane.channelName = channel.name || "";
        console.log("[RageX] selectChannel: assigned to pane", pane.id, "channelId=", pane.channelId);
        await loadMessages(pane);
        saveSession();
        render();
    }

    async function send(pane, value) {
        const content = value.trim();
        if (!pane.channelId || !content) return;
        try {
            await api.sendMessage(pane.channelId, content);
            const textarea = document.querySelector('[data-compose="' + pane.id + '"]');
            if (textarea) textarea.value = "";
            await loadMessages(pane);
            render();
        } catch (error) { showError(error); }
    }

    function channelSidebar() {
        console.log("[RageX] channelSidebar: guildId=", state.guildId, "guilds count=", state.guilds.length, "channels keys=", Object.keys(state.channels || {}));
        const guildButtons = state.guilds.map(guild => '<button class="guild ' + (guild.id === state.guildId ? "selected" : "") + '" data-guild="' + esc(guild.id) + '" title="' + esc(guild.name) + '">' + esc((guild.name || "?").slice(0, 1)) + '</button>').join("");
        const dms = state.dms.map(channel => '<button class="channel" data-channel="' + esc(channel.id) + '"><span>DM</span>' + esc(channel.name) + '</button>').join("");
        const chList = state.channels[state.guildId] || [];
        console.log("[RageX] channelSidebar: channels for guild", state.guildId, "=", chList.length);
        const channels = chList.map(channel => '<button class="channel" data-channel="' + esc(channel.id) + '"><span>#</span>' + esc(channel.name) + '</button>').join("");
        return '<aside class="sidebar"><div class="guilds">' + guildButtons + '</div><div class="channel-pane"><div class="side-title">Direct Messages</div><div class="channel-list">' + dms + '</div><div class="side-title">' + esc(state.guilds.find(guild => guild.id === state.guildId)?.name || "Channels") + '</div><div class="channel-list">' + channels + '</div></div></aside>';
    }

    function render() {
        applyTheme(state.theme);
        const panes = state.panes.map(pane => {
            const messages = pane.messages.map(message => {
            const content = esc(message.content);
            const images = content.match(/https:\/\/[^\s]+\.(?:png|jpg|jpeg|gif|webp)/gi) || [];
            const hasImages = images.length > 0;
            const textOnly = hasImages ? "" : content;
            return '<article class="message"><div class="author">' + esc(message.author?.name) + '<time>' + esc(new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) + '</time></div>' +
            (hasImages ? '<div class="image-grid">' + images.map(img => '<img src="' + esc(img) + '" alt="image">').join("") + '</div>' : '') +
            (textOnly ? '<div class="content">' + textOnly + '</div>' : '') +
            '</article>';
        }).join("");
            return '<section class="pane"><header class="pane-head"><button class="pick" data-pick="' + esc(pane.id) + '">#</button><strong>' + esc(pane.channelName || "Choose a channel") + '</strong></header><div class="feed">' + (messages || '<div class="empty">' + (pane.channelId ? "No messages yet" : "Choose a channel") + '</div>') + '</div><form class="compose" data-form="' + esc(pane.id) + '"><textarea data-compose="' + esc(pane.id) + '" placeholder="Enter to send · Shift+Enter for newline" ' + (pane.channelId ? "" : "disabled") + '></textarea><button ' + (pane.channelId ? "" : "disabled") + '>Send</button></form></section>';
        }).join("");
        root.innerHTML = '<header class="toolbar"><strong>RageX Multi-Tab</strong><select id="theme"><option value="discord">Discord</option><option value="midnight">Midnight</option><option value="nord">Nord</option></select><nav>' +
            Object.keys(layouts).map(layout => '<button data-layout="' + layout + '" class="' + (layout === state.layout ? "selected" : "") + '">' + layout + '</button>').join("") + '<button id="close">×</button></nav></header><div class="workspace">' + channelSidebar() + '<main class="panes ' + (state.layout === "stacked" ? "stacked" : state.layout === "focus" ? "focus" : state.layout.startsWith("1x") ? "one-row" : "") + '">' + panes + '</main></div><div id="rx-error" hidden></div>';
        root.querySelector("#theme").value = state.theme;
        root.querySelector("#theme").addEventListener("change", event => { state.theme = event.target.value; applyTheme(state.theme); saveSession(); });
                // Remove old listener to prevent duplicates on re-render
        const oldClick = root._ragexClick;
        if (oldClick) root.removeEventListener("click", oldClick);
        const clickHandler = event => {
            console.log("[RageX] Click event target:", event.target?.tagName, event.target?.className);
            const btn = event.target.closest("[data-layout],[data-guild],[data-channel],[data-pick]");
            if (!btn) { console.log("[RageX] No matching button ancestor"); return; }
            console.log("[RageX] Click:", btn.dataset.layout || btn.dataset.guild || btn.dataset.channel || btn.dataset.pick, "tagName=", btn.tagName);
            if (btn.dataset.layout) setLayout(btn.dataset.layout);
            else if (btn.dataset.guild) { state.guildId = btn.dataset.guild; console.log("[RageX] Guild set to", state.guildId); render(); }
            else if (btn.dataset.channel) {
                console.log("[RageX] Looking for channel", btn.dataset.channel, "in guild", state.guildId);
                console.log("[RageX] channels keys:", Object.keys(state.channels || {}));
                console.log("[RageX] channels[guildId]:", state.channels[state.guildId]);
                const channel = [...state.dms, ...(state.channels[state.guildId] || [])].find(item => item.id === btn.dataset.channel);
                console.log("[RageX] Channel found:", channel ? channel.name : "NOT FOUND", "guildId=", state.guildId);
                void selectChannel(channel);
            }
            else if (btn.dataset.pick) { state.pickerPaneId = btn.dataset.pick; render(); }
        };
        root._ragexClick = clickHandler;
        root.addEventListener("click", clickHandler);
        root.querySelectorAll("[data-form]").forEach(form => form.addEventListener("submit", event => {
            event.preventDefault();
            const pane = state.panes.find(item => item.id === form.dataset.form);
            const textarea = form.querySelector("textarea");
            if (pane && textarea) void send(pane, textarea.value);
        }));
        root.querySelectorAll("textarea").forEach(textarea => textarea.addEventListener("keydown", event => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            const pane = state.panes.find(item => item.id === textarea.dataset.compose);
            if (pane) void send(pane, textarea.value);
        }));
        root.querySelector("#close").addEventListener("click", () => window.close());
        // Auto-scroll all feeds to bottom
        root.querySelectorAll(".feed").forEach(feed => { feed.scrollTop = feed.scrollHeight; });
    }

    async function initialize() {
        try {
            const [channels, saved] = await Promise.all([api.getChannels(), api.loadSession()]);
            if (channels.error) showError(new Error("getChannels: " + channels.error));
            state.guilds = channels.guilds || [];
            state.channels = channels.channels || {};
            state.dms = channels.dms || [];
            if (saved?.version === 1 && Array.isArray(saved.panes) && saved.panes.length) {
                state.theme = themeVars[saved.theme] ? saved.theme : config.theme;
                state.layout = layouts[saved.layout] ? saved.layout : config.defaultLayout;
                state.panes = saved.panes.slice(0, 8).map(pane => ({ ...makePane(), ...pane, messages: [] }));
                state.panes.length = layouts[state.layout];
            } else state.panes = Array.from({ length: layouts[config.defaultLayout] || config.defaultPaneCount || 1 }, makePane);
            state.pickerPaneId = state.panes[0]?.id ?? null;
            await Promise.all(state.panes.map(loadMessages));
        } catch (error) {
            state.panes = [makePane()];
            showError(error);
        }
        render();
    }

    window.addEventListener("beforeunload", () => {
        void api.saveSession({ version: 1, theme: state.theme, layout: state.layout, panes: state.panes.map(({ id, channelId, guildId, channelName }) => ({ id, channelId, guildId, channelName })) }).catch(() => {});
    });
    void initialize();
})();`;

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RageX Multi-Tab</title><style>
:root{--bg:#1e1f22;--panel:#2b2d31;--panel2:#383a40;--text:#dbdee1;--muted:#949ba4;--accent:#5865f2;--border:#3f4147;font:14px system-ui,sans-serif;color:var(--text);background:var(--bg)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);height:100vh;overflow:hidden}#ragex-root{height:100%;display:flex;flex-direction:column}.toolbar{height:48px;display:flex;align-items:center;gap:12px;padding:0 12px;background:var(--panel);border-bottom:1px solid var(--border)}.toolbar strong{margin-right:auto}.toolbar nav{display:flex;gap:4px}.toolbar button,.toolbar select,.channel,.guild,.pick,.compose button{background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:4px;padding:5px 8px;cursor:pointer}.toolbar button.selected,.guild.selected{background:var(--accent);color:white}.workspace{flex:1;min-height:0;display:flex}.sidebar{width:290px;min-width:260px;display:flex;background:var(--panel);border-right:1px solid var(--border);min-height:0}.guilds{width:56px;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:8px;border-right:1px solid var(--border)}.guild{width:40px;height:40px;border-radius:50%;font-weight:700}.channel-pane{flex:1;min-width:0;overflow:auto}.side-title{padding:12px 10px 6px;color:var(--muted);font-size:11px;text-transform:uppercase;font-weight:700}.channel-list{display:flex;flex-direction:column;gap:2px;padding:0 6px 8px}.channel{text-align:left;border:0;background:transparent;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}.channel:hover{background:var(--panel2)}.channel span{color:var(--muted);padding-right:6px}.panes{flex:1;min-width:0;min-height:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:6px;padding:6px;overflow:auto}.pane{display:flex;flex-direction:column;min-width:0;min-height:180px;background:var(--panel);border:1px solid var(--border);border-radius:8px;overflow:hidden}.pane-head{height:36px;display:flex;align-items:center;gap:8px;padding:4px 8px;background:var(--panel);border-bottom:1px solid var(--border)}.pane-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.feed{flex:1;min-height:0;overflow:auto}.message{padding:7px 10px;border-bottom:1px solid var(--border);white-space:pre-wrap;overflow-wrap:anywhere}.author{font-weight:700;color:var(--accent);display:flex;gap:10px}.author time{font-size:11px;font-weight:400;color:var(--muted)}.empty{height:100%;display:grid;place-items:center;color:var(--muted)}.compose{display:flex;gap:6px;padding:8px;background:var(--panel2);border-top:1px solid var(--border)}.compose textarea{flex:1;min-width:0;resize:vertical;max-height:120px;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:4px;padding:8px;font:inherit}.compose button{background:var(--accent);color:white}.focus .pane:first-child{grid-row:span 2}.stacked{grid-template-columns:minmax(0,1fr);grid-template-rows:none;align-content:start}.stacked .pane{min-height:280px}#rx-error{position:fixed;bottom:12px;left:50%;transform:translateX(-50%);background:#b42332;color:#fff;padding:8px 14px;border-radius:6px;max-width:80vw}#rx-error[hidden]{display:none}
</style></head><body data-theme="${config.theme}"><div id="ragex-root"></div><script>${script}</script></body></html>`;
}

export async function openRagexWindow(event: Electron.IpcMainInvokeEvent, rawConfig: Partial<RageXConfig>) {
    discordWebContents = event.sender;
    if (ragexWindow && !ragexWindow.isDestroyed()) {
        ragexWindow.show();
        ragexWindow.focus();
        return { success: true, reused: true };
    }

    const config: RageXConfig = {
        theme: rawConfig.theme === "midnight" || rawConfig.theme === "nord" ? rawConfig.theme : "discord",
        defaultLayout: ["1x1", "1x2", "2x2", "focus", "stacked"].includes(rawConfig.defaultLayout ?? "") ? rawConfig.defaultLayout as RageXConfig["defaultLayout"] : "2x2",
        defaultPaneCount: Math.max(1, Math.min(8, Number(rawConfig.defaultPaneCount) || 4))
    };

    if (!ipcHandlersRegistered) {
        registerIpcHandlers();
    }

    const win = ragexWindow = new BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 760,
        minHeight: 520,
        show: false,
        title: "RageX Multi-Tab",
        webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
    });
    allowedWindowContents.add(win.webContents);
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show(); });
    const wc = win.webContents;
    win.on("closed", () => {
        try { allowedWindowContents.delete(wc); } catch {}
        if (ragexWindow === win) ragexWindow = null;
    });
    void win.loadURL("data:text/html," + encodeURIComponent(createWindowHtml(config))).catch(error => {
        console.error("[RageXMultiTab] Failed to load separate window", error);
        if (!win.isDestroyed()) win.close();
    });
    return { success: true };
}
