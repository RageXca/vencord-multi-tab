import assert from "node:assert/strict";
import test from "node:test";

import { createMultiTabShortcutHandler } from "./shortcut";

test("Ctrl+Shift+G prevents the default and opens the separate window", () => {
    let opened = 0;
    let prevented = 0;
    const handler = createMultiTabShortcutHandler(() => opened++);

    handler({ code: "KeyG", ctrlKey: true, shiftKey: true, repeat: false, preventDefault: () => { prevented++; } } as unknown as KeyboardEvent);

    assert.equal(opened, 1);
    assert.equal(prevented, 1);
});

test("other keys, incomplete shortcuts, and repeats do not open another window", () => {
    let opened = 0;
    const handler = createMultiTabShortcutHandler(() => opened++);
    const event = (code: string, ctrlKey: boolean, shiftKey: boolean, repeat = false) => ({ code, ctrlKey, shiftKey, repeat, preventDefault() {} } as KeyboardEvent);

    handler(event("KeyG", true, false));
    handler(event("KeyG", false, true));
    handler(event("KeyX", true, true));
    handler(event("KeyG", true, true, true));

    assert.equal(opened, 0);
});
