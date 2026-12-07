export function createMultiTabShortcutHandler(openWindow: () => void) {
    return (event: KeyboardEvent) => {
        if (event.code !== "KeyG" || !event.ctrlKey || !event.shiftKey || event.repeat) return;
        event.preventDefault();
        openWindow();
    };
}
