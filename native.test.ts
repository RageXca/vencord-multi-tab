import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadNative() {
    const source = readFileSync(new URL("./native.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText;
    const windows: any[] = [];
    const ipcHandlers = new Map<string, (...args: any[]) => any>();
    const discordScripts: string[] = [];
    const discordSender = { isDestroyed: () => false, executeJavaScript: async (script: string) => { discordScripts.push(script); return script.includes("DataStore.get") ? { version: 1, panes: [] } : true; } };
    class FakeBrowserWindow {
        url = "";
        focusCount = 0;
        showCount = 0;
        listeners: Record<string, () => void> = {};
        webContents = { id: windows.length + 1, isDestroyed: () => false };
        constructor() { windows.push(this); this.webContents.id = windows.length; }
        loadURL(url: string) { this.url = url; this.listeners["ready-to-show"]?.(); return Promise.resolve(); }
        once(name: string, callback: () => void) { this.listeners[name] = callback; }
        on(name: string, callback: () => void) { this.listeners[name] = callback; }
        show() { this.showCount++; }
        focus() { this.focusCount++; }
        close() {}
        isDestroyed() { return false; }
    }
    const electron = { BrowserWindow: FakeBrowserWindow, ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => ipcHandlers.set(name, handler) } };
    const nativeModule = { exports: {} as Record<string, any> };
    const harness = { discordScripts };
    const localRequire = (name: string) => name === "electron" ? electron : {};
    runInNewContext(compiled, { console, require: localRequire, module: nativeModule, exports: nativeModule.exports, harness });
    return { api: nativeModule.exports, windows, ipcHandlers, discordSender, discordScripts, harness };
}

test("native opener creates a separate window with a self-contained, parseable UI", async () => {
    const { api, windows, ipcHandlers, discordSender, harness } = loadNative();
    const config = { theme: "midnight", defaultLayout: "2x2", defaultPaneCount: 4 };
    const event = { sender: discordSender };

    await api.openRagexWindow(event, config);
    const windowEvent = { sender: windows[0].webContents };
    assert.ok(windows.length === 1);
    assert.ok(windows[0].url.startsWith("data:text/html,"));
    assert.equal(windows[0].showCount, 1);
    const html = decodeURIComponent(windows[0].url.slice(windows[0].url.indexOf(",") + 1));
    assert.match(html, /data-theme="midnight"/);
    for (const layout of ["1x1", "1x2", "2x2", "focus", "stacked"]) assert.ok(html.includes(layout));
    assert.match(html, /Enter/);
    assert.match(html, /loadSession|ragex:loadSession/);
    assert.doesNotMatch(html, /unpkg\.com|cdn\.jsdelivr\.net/);
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        const jsFile = ts.createSourceFile("window-script.js", script, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        const diagnostic = jsFile.parseDiagnostics[0];
        const location = diagnostic && jsFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
        assert.equal(jsFile.parseDiagnostics.length, 0, `${location?.line + 1}:${location?.character + 1} ${ts.flattenDiagnosticMessageText(diagnostic?.messageText ?? "", "\n")}`);
    }
    const windowEvent = { sender: windows[0].webContents };
    const [themes, layouts] = await Promise.all([
        ipcHandlers.get("ragex:loadSession")!(windowEvent),
        ipcHandlers.get("ragex:saveSession")!(windowEvent, { version: 1, theme: "nord", layout: "focus", panes: [] })
    ]);
    assert.equal(themes.version, 1);
    assert.equal(themes.panes.length, 0);
    assert.equal(layouts, true);
    assert.ok(harness.discordScripts.some(script => script.includes("Vencord.Api.DataStore.get")));
    assert.ok(harness.discordScripts.some(script => script.includes("Vencord.Api.DataStore.set")));
    assert.ok(harness.discordScripts.every(script => !script.includes("executeJavaScript(")));

    await api.openRagexWindow(windowEvent, config);
    assert.equal(windows.length, 1);
    assert.equal(windows[0].focusCount, 1);
});

test("native data IPC rejects calls from other windows and invalid message arguments", async () => {
    const { api, ipcHandlers, discordSender, harness, windows } = loadNative();
    const event = { sender: discordSender };
    await api.openRagexWindow(event, { theme: "discord", defaultLayout: "1x1", defaultPaneCount: 1 });
    const windowEvent = { sender: windows[0].webContents };
    const handlers = ["ragex:getChannels", "ragex:getMessages", "ragex:loadSession", "ragex:saveSession", "ragex:sendMessage"];
    assert.deepEqual([...ipcHandlers.keys()].sort(), handlers.sort());
    const unauthorized = { sender: { isDestroyed: () => false } };
    await assert.rejects(() => ipcHandlers.get("ragex:getMessages")!(unauthorized, "12345678901234567"), /Unauthorized/);
    const getMessages = ipcHandlers.get("ragex:getMessages")!;
    await assert.rejects(() => getMessages(windowEvent, "bad-id"), /Invalid channel ID/);
    const saveSession = ipcHandlers.get("ragex:saveSession")!;
    await assert.rejects(() => saveSession(windowEvent, []), /Invalid session/);
    const sendMessage = ipcHandlers.get("ragex:sendMessage")!;
    await assert.rejects(() => sendMessage(windowEvent, "12345678901234567", "  "), /Message cannot be empty/);
    await sendMessage(windowEvent, "12345678901234567", "safe text");
    assert.match(harness.discordScripts.at(-1) || "", /safe text/);
});
