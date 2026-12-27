/** Physical key events -> controller -> key trie -> ex commands
 *
 * Parsing is split between keyseq.ts (what do these keys mean?) and
 * controller_content.ts (which keys are held?), so test them together.
 */
import { acceptKey } from "@src/content/controller_content"
import { acceptExCmd } from "@src/lib/controller"
import * as ks from "@src/lib/keyseq"

let mockTrie: ks.KeyTrieNode

jest.mock("@src/lib/controller", () => ({
    ...jest.requireActual("@src/lib/controller"),
    acceptExCmd: jest.fn(() => Promise.resolve()),
}))

// Events made by tests are never trusted
jest.mock("@src/lib/keyseq", () => ({
    ...jest.requireActual("@src/lib/keyseq"),
    isTrustedKeyboardEvent: (e: unknown) => e instanceof KeyboardEvent,
}))

// Use the test's binds rather than the config's
jest.mock("@src/parsers/genericmode", () => ({
    parser: (_conf: string, keys: ks.MinimalKey[], counts: boolean) =>
        jest.requireActual("@src/lib/keyseq").parse(keys, mockTrie, counts),
}))

const held = new Set<string>()

function send(type: string, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent(type, {
        key,
        code: "Key" + key.toUpperCase(),
        cancelable: true,
        ...init,
    })
    Object.defineProperty(event, "target", { value: document.body })
    acceptKey(event as ks.TrustedKeyboardEvent)
    return event
}

function down(key: string, init: KeyboardEventInit = {}) {
    held.add(key)
    return send("keydown", key, init)
}
const repeat = (key: string, init: KeyboardEventInit = {}) =>
    down(key, { ...init, repeat: true })
function up(key: string) {
    held.delete(key)
    return send("keyup", key)
}
function tap(...keys: string[]) {
    keys.forEach(key => {
        down(key)
        up(key)
    })
}

const commands = () => jest.mocked(acceptExCmd).mock.calls.map(([ex]) => ex)

function bind(binds: Record<string, string>) {
    mockTrie = ks.keyMapToKeyTrie(
        new Map(
            Object.entries(binds).map(([keys, ex]) => [
                ks.mapstrToKeyseq(keys),
                ex,
            ]),
        ),
    )
}

beforeEach(() => {
    // The controller is a singleton: release everything and break any partial sequence
    bind({})
    Array.from(held).forEach(up)
    tap("z")
    jest.mocked(acceptExCmd).mockClear()
})

test("keyups don't break a sequence, but can match once it's finished", () => {
    bind({ gg: "seq", "<U-g>": "keyup" })
    tap("g")
    expect(commands()).toEqual([])
    down("g")
    expect(commands()).toEqual(["seq"])
    up("g")
    expect(commands()).toEqual(["seq", "keyup"])
})

test("overlapping keypresses don't break a sequence", () => {
    bind({ abc: "seq" })
    down("a")
    down("b")
    up("a")
    down("c")
    up("b")
    up("c")
    expect(commands()).toEqual(["seq"])
})

test("plain binds run again on repeats", () => {
    bind({ x: "cmd" })
    down("x")
    repeat("x")
    repeat("x")
    up("x")
    expect(commands()).toEqual(["cmd", "cmd", "cmd"])
})

test("holding a key mid-sequence doesn't abandon the sequence", () => {
    bind({ got: "quickmark", o: "open" })
    tap("g")
    down("o")
    repeat("o")
    repeat("o")
    up("o")
    tap("t")
    expect(commands()).toEqual(["quickmark"])
})

test("<R-x> repeats the end of a sequence until released", () => {
    bind({ "ab<R-c>": "sticky", c: "plain" })
    tap("a", "b")
    down("c")
    repeat("c")
    repeat("c")
    expect(commands()).toEqual(["sticky", "sticky", "sticky"])
    up("c")
    tap("c")
    expect(commands()).toEqual(["sticky", "sticky", "sticky", "plain"])
})

test("<D-x> ignores repeats but lets its keyup match", () => {
    bind({ "<D-x>": "start", "<U-x>": "stop" })
    down("x")
    repeat("x")
    repeat("x")
    expect(commands()).toEqual(["start"])
    up("x")
    expect(commands()).toEqual(["start", "stop"])
})

test("<P-x> ignores repeats and its keyup", () => {
    bind({ "<P-x>": "press", "<U-x>": "keyup" })
    down("x")
    repeat("x")
    up("x")
    expect(commands()).toEqual(["press"])
})

test("the page doesn't see matched keys or their keyups", () => {
    bind({ x: "cmd" })
    expect(down("x").defaultPrevented).toBe(true)
    expect(up("x").defaultPrevented).toBe(true)
    expect(down("y").defaultPrevented).toBe(false)
    expect(up("y").defaultPrevented).toBe(false)
})
