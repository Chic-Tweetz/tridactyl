import {
    messageOwnTab,
    addListener,
    attributeCaller,
} from "@src/lib/messaging"
import * as DOM from "@src/lib/dom"
import * as _EditorCmds from "@src/lib/editor"

export const EditorCmds = new Proxy(_EditorCmds, {
    get(target, property) {
        if (target[property]) {
            return (...args) => {
                if (
                    (DOM.activeElement())?.ownerDocument?.defaultView?.location?.href ===
                    browser.runtime.getURL("static/commandline.html")
                ) {
                    return messageOwnTab(
                        "commandline_frame",
                        "editor_function",
                        [property].concat(args),
                    )
                }
                return _EditorCmds[property](DOM.getLastUsedInput(), ...args)
            }
        }
        return target[property]
    },
})

export function textEditProxy(input: HTMLElement) {
    return new Proxy(_EditorCmds, {
        get(_target, property) {
            return (...args) => _EditorCmds[property](input, ...args)
        },
    })
}

addListener("editorfn_content", attributeCaller(EditorCmds))
