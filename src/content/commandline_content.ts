/** Inject an input element into unsuspecting webpages and provide an API for interaction with tridactyl */

import Logger from "@src/lib/logging"
import * as config from "@src/lib/config"
import { theme } from "@src/content/styling"
import * as Messaging from "@src/lib/messaging"
import * as customCompletions from "@src/content/completions_content"
import * as keyseq from "@src/lib/keyseq"
import * as tri_editor from "@src/lib/editor"
import { contentState } from "@src/content/state_content"
// import { canceller } from "@src/content/controller_content"
import * as macros from "@src/content/macros_content"

import * as hud from "@src/content/hud"
const logger = new Logger("messaging")
const cmdline_logger = new Logger("cmdline")

/* TODO:
    CSS
    Friendliest-to-webpage way of injecting commandline bar?
    Security: how to prevent other people's JS from seeing or accessing the bar or its output?
        - Method here is isolation via iframe
            - Web content can replace the iframe, but can't view or edit its content.
            - see doc/escalating-privilege.md for other approaches.
*/

// inject the commandline iframe into a content page

// let iframe_blocked = false
let noiframe = "false"

let cmdline_iframe: HTMLIFrameElement
let iframeReady: Promise<void>
let resolveIframeReady: () => void
let iframeGeneration = ""
let iframeWaiters: ((iframe: HTMLIFrameElement, cli: HTMLTextAreaElement) => void)[] = []

function resizeIframe() {
    if (cmdline_iframe.inert) return
    cmdline_iframe.style.setProperty(
        "height",
        cmdline_iframe.contentWindow.document.body.offsetHeight + "px",
        "important",
    )
}
const resizeObserver = new ResizeObserver(resizeIframe)

export function makeIframe() {
    resolveIframeReady?.()
    iframeGeneration = Math.random().toString()

    cmdline_iframe = window.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "iframe",
    ) as HTMLIFrameElement
    cmdline_iframe.className = "cleanslate"
    cmdline_iframe.setAttribute(
        "src",
        browser.runtime.getURL("static/commandline.html"),
    )
    cmdline_iframe.setAttribute("id", "cmdline_iframe")

    cmdline_iframe.addEventListener("load", () => {
        resolveIframeReady()
        if (!cmdline_iframe.contentDocument) {

            // Lazy iframes cause 5-second wait before popup shows
            // setting ready = true only helps after the first time it opens
            // Something like this and or iframeReady/resolveIframeReady might help
            (cmdline_iframe as any).ready = true

            console.warn("CSP restricting access to iframe document.")

            noiframe = "true"
            Messaging.addListener(
                "commandline_frame",
                (msg, _sender, _sendResponse) => {
                    Messaging.messageOwnTab("stop_buffering_page_keys")

                    if (msg.command === "fillcmdline") {
                        // seems trailing spaces are trimmed when messaged so can't handle that here
                        Messaging.messageOwnTab(
                            "controller_content",
                            "acceptExCmd",
                            [
                                "popupcmdline" +
                                    (msg.args[1] ? "" : "_notrail") +
                                    " " +
                                    msg.args[0],
                            ],
                        )
                    }
                },
            )
            Messaging.messageOwnTab(
                "commandline_frame_ready_to_receive_messages",
            )
        } else {
            const win = cmdline_iframe.contentWindow
            win.addEventListener("focus", () => {
                contentState.pseudo_mode = "ex"
                // The key canceller was keeping KeyUp events from binds like ":" which focus the commandline
                // canceller.clearQueue()
            })
            // HUD stuff broke blur listening apparently
            win.addEventListener("blur", () => {
                if (contentState.pseudo_mode === "ex")
                    contentState.pseudo_mode = ""
            })

            iframeWaiters.forEach(waiter => waiter(cmdline_iframe, cmdline_iframe.contentDocument.querySelector("#tridactyl-input")))
            iframeWaiters = []

            // Not necessarily going to use this at all
            // but it is interesting because it means we can access the top window from the cmdline frame and vice versa
            // This just lets the cmdline frame directly call tri[type][command](...args) in the messageOwnTab style
            const cmdlineTriWindow = (win as any).wrappedJSObject
            if (cmdlineTriWindow?.tri) {
                cmdlineTriWindow.tri.commandline_frame.setTopWindowTriAttributeCaller(
                    exportFunction(
                        (type: string, command: string, args: any[]) => {
                            // No need to clone results over, but might be good to wait for promises to resolve
                            // Must use the inner window's Promise object otherwise this will be Restricted { } and still not wait for the promise
                            const p = cmdlineTriWindow.Promise.withResolvers()
                            Promise.resolve(window["tri"][type][command](...args))
                                .then(() => p.resolve(true))
                                .catch(() => p.reject(false))
                            return p.promise
                        },
                        cmdlineTriWindow,
                    )
                )

                // INTERESTING. Useful?
                // no not really, you can just use [iframe].contentWindow.wrappedJSObject
                // window["tri"]["commandline_frame"] = cmdlineTriWindow.tri.commandline_frame
            }
            // you know what let's add a fire and forget one too
            if (cmdlineTriWindow?.tri) {
                cmdlineTriWindow.tri.commandline_frame.setTopWindowTriAttributeCaller(
                    exportFunction(
                        (type: string, command: string, args: any[]) => {
                            window["tri"][type][command](...args)
                        },
                        cmdlineTriWindow,
                    ),
                    true,
                )
            }
        }
    })
    cmdline_iframe.name = iframeGeneration
    iframeReady = new Promise(resolve => (resolveIframeReady = resolve))
    hide()
}

export function resize_iframe() {
    cmdline_iframe.style.setProperty(
        "height",
        cmdline_iframe.contentDocument.body.offsetHeight + "px",
        "important"
    )
}

makeIframe()

Messaging.addListener("commandline_frame_ready_to_receive_messages", message => message.command === iframeGeneration && ((cmdline_iframe as any).ready = true) && resolveIframeReady())
theme(window.document.querySelector(":root"))

let enabled = false

const hudOptions: hud.UIElementOptions =  {
    mouseable: true,
    layer: "cmdline",
    popover: true,
    startHidden: true,
    hidingOptions: {
        hideClasses: [
            ["hidden"],
        ],
        hideStyles: [
            ["height", "0", true],
        ],
    },
    unique: true,
    name: "cmdline_iframe",
}

/** Initialise the cmdline_iframe eagerly or on demand according to config/noiframe. */
async function init(onDemand = false) {
    noiframe = await config.getAsync("noiframe")
    const notridactyl = await config.getAsync("superignore")

    if (
        document.contentType != "application/xhtml+xml" &&
        document.contentType.includes("xml")
    ) {
        logger.info("Content type is xml; aborting iframe injection.")
        return
    }

    if ((noiframe === "false" || (onDemand && noiframe === "lazy")) && notridactyl !== "true" && !enabled) {
        hud.addElement(cmdline_iframe, hudOptions)
        enabled = true

        // Fix #5050: reinsert iframe after React throws a tantrum
        config.getAsync("commandlineterriblewebsitefix").then(enabled => {
            if (enabled == "true") {
                reactIsCrap()
            } else {
                new MutationObserver(changes =>
                    changes.find(change => {
                        for (const addedNode of change.addedNodes) {
                            // detect React server-side render failure by added <link rel='modulepreload'>
                            if (
                                addedNode instanceof HTMLLinkElement &&
                                addedNode.rel === "modulepreload"
                            ) {
                                reactIsCrap()
                            }
                        }
                    }),
                ).observe(hud.getHudShadowHost().parentNode || document.documentElement, {
                    childList: true,
                    subtree: true,
                })
            }
        })
    }
    return enabled
}

/**
 *  Get the most recently created cmdline iframe.
 *  It may not yet be attached to the page.
 *  We may create a new one so this should not be considered reliable.
 *  Always call this function instead of storing the result in a variable.
 *  May be undefined. Use onIframeReady to ensure the iframe is available.
 */
export function getIframe() {
    return cmdline_iframe
}

/**
 * In case you ever want to grab the current value or something.
 * Adding this because I have used the input in :js scripts in the past.
 */
export function getCli() {
    if (!cmdline_iframe?.isConnected || !cmdline_iframe.contentDocument) return null
    return cmdline_iframe.contentDocument.querySelector("#tridactyl-input")
}

/**
 * Some :js scripts may only work with the cmdline/iframe already in place.
 * This should (mostly) let you queue up anything you want to run once it's available.
 * If cmdline_iframe is connected and loaded, callback will run immediately.
 * If the iframe is removed and recreated, the callback will not be called again.
 * TODO: Perhaps an optional failure callback would help in such cases.
 */
export function onIframeReady(callback: (iframe: HTMLIFrameElement, cli: HTMLTextAreaElement) => void) {
    if (cmdline_iframe.isConnected && cmdline_iframe.contentDocument) {
        callback(cmdline_iframe, cmdline_iframe.contentDocument.querySelector("#tridactyl-input"))
        return
    }
    iframeWaiters.push(callback)
}

let hammering_react = false
export async function reactIsCrap() {
    if (hammering_react) return
    hammering_react = true
    cmdline_logger.warning(
        "Possible react server-side render failure detected, starting iframe protection loop",
    )
    while (true) {
        if (cmdline_iframe.contentWindow == null) {
            makeIframe()
            hud.addElement(cmdline_iframe, hudOptions)
        }
        await new Promise(resolve => setTimeout(resolve, 500))
    }
}

// Load the iframe immediately if we can (happens if tridactyl is reloaded or on ImageDocument)
// Else load lazily to avoid upsetting page JS that hates foreign iframes.
init().catch(() => {
    // Surrender event loop with setTimeout() to page JS in case it's still doing stuff.
    document.addEventListener("DOMContentLoaded", () =>
        setTimeout(() => {
            init().catch(e =>
                logger.error("Couldn't initialise cmdline_iframe!", e),
            )
        }, 0),
    )
})

export function ensureIframeExists() {
    if (enabled && !hud.isConnected(cmdline_iframe)) {
        makeIframe()
        hud.addElement(cmdline_iframe, hudOptions)
    }
}

/** Got to be in content if you want to supply a callback
 *  this is for the search bar so we can do incsearch
 *  but we could also do this for that IME issue
 *  https://github.com/tridactyl/tridactyl/discussions/5337
 *
 *  we're just creating an input element & putting it in place of the normal input
 *
 *  oninput only takes a string (the input value) rather than the raw event for simplicity
 *  onaccept and oncancel will listen for <Enter> or <Escape> (by default)
 *
 *  text binds (text.kill_word etc) won't do anything (right now)
 *  but you can import the editor library and make them work no problem
 *
 *  the keybind parsing is pretty janky
 *  usually it'll take exmaps and filter out most ex. binds
 *
 *  but if there's a keymap called ex[name]maps it'll use that
 *  so you can set up different binds per custom input
 *
 *  should probably at least ensure only one "alternate input" can exist
 */
export async function showAlternateInput(
    oninput: (arg0: string) => void,
    onaccept?: (arg0: string) => void,
    oncancel?: (arg0: string) => void,
    name = "find",
) {
    ensureIframeExists()
    await show(true)

    let normalInput: any
    try {
        normalInput =
            cmdline_iframe.contentDocument.querySelector("#tridactyl-input")
        normalInput.style.display = "none"
    } catch (e) {
        logger.error(e)
        return null
    }

    const inp = document.createElement("textarea")
    inp.oninput = _event => oninput(inp.value)
    // might be best to change CSS rules from IDs to classes if you wanna do this
    inp.classList.add("tridactyl-input")
    if (name) {
        inp.classList.add(name)
        cmdline_iframe.contentDocument
            .querySelector("#tridactyl-colon")
            .classList.add(name)
    }

    const cleanup = () => {
        if (name) {
            inp.classList.add(name)
            cmdline_iframe.contentDocument
                .querySelector("#tridactyl-colon")
                .classList.remove(name)
        }
        normalInput.style.display = ""
        inp.remove()
        hide_and_blur()
    }

    inp.onblur = () => {
        // actually not sure
        // normalInput.style.display = ""
        // hide_and_blur()
        // oncancel?.(inp.value)
        // inp.remove()
        cleanup()
    }

    // This does seem a bit silly
    // let keymap
    // try {
    //     keymap = keyseq.keyMap("ex" + name + "maps")
    // } catch (e) {
    //     keymap = keyseq.keyMap("exmaps")
    // }

    // Don't think we'd want any other ex. binds
    // but what if you truly wanted to call an ex. command...?
    // const iter = keymap
    //     .entries()
    //     .filter(
    //         ([_keys, cmd]) =>
    //             !cmd.startsWith("ex.") ||
    //             cmd === "ex.accept_line" ||
    //             cmd === "ex.hide_and_clear",
    //     )

    // const filteredMap = new Map()

    // let next = iter.next()
    // while (!next.done) {
    //     filteredMap.set(next.value[0], next.value[1])
    //     next = iter.next()
    // }
    // keymap = filteredMap

    let keytrie
    try {
        keytrie = keyseq.keyTrie("ex" + name + "maps")
    } catch (e) {
        keytrie = keyseq.keyTrie("exmaps")
    }

    let keys = []
    inp.addEventListener(
        "keydown",
        guarded(e => {
            e.stopImmediatePropagation()
            keys.push(keyseq.minimalKeyFromKeyboardEvent(e))
            const parsed = keyseq.parse(keys, keytrie)
            if (parsed.isMatch) {
                e.preventDefault()
                if (parsed.value) {
                    if (parsed.value === "ex.accept_line") {
                        cleanup()
                        setTimeout(() => onaccept?.(inp.value))
                    } else if (parsed.value === "ex.hide_and_clear") {
                        normalInput.style.display = ""
                        cleanup()
                        // not convinced we're returning focus to the main window in time
                        setTimeout(() => oncancel?.(inp.value))
                    } else if ((parsed.value as string).startsWith("text.")) {
                        const args = (parsed.value as string)
                            .slice("text.".length)
                            .split(" ")
                        editor_function(
                            inp,
                            args.shift() as keyof typeof tri_editor,
                            ...args,
                        )
                    } else {
                        acceptExCmd(parsed.value as ExCommand)
                    }
                    keys = []
                }
            } else {
                keys = []
            }
        }),
        true,
    )

    normalInput.parentElement.appendChild(inp)
    // Doesn't seem to work straight away?
    setTimeout(() => inp.focus())
}

// this will work for our custom inputs yes?
function editor_function(
    input: HTMLElement,
    fn_name: keyof typeof tri_editor,
    ...args
) {
    if (tri_editor[fn_name]) {
        return tri_editor[fn_name](input, ...args)
    } else {
        // The user is using the command line so we can't log message there
        // logger.error(`No editor function named ${fn_name}!`)
        console.error(`No editor function named ${fn_name}!`)
    }
}

/* In some cases page modals/overlays may interfere with CLI focus.
 * Example: opening the inbox on app.discord.com and trying to use 'o' or ':' etc
 * Calling focus on the input element itself doesn't work, the iframe also needs to be given focus
 * for some strange reason... all the stranger considering the iframe is within a HUD iframe...
 * Anyway, calling this from within the commandline_content "noblur" seems to fix it in that case.
 */
export function focusIframe() {
    cmdline_iframe?.focus()
}

export async function show(hidehover = false, deadline = Date.now() + 5000) {
    try {
        if (!enabled && !(await init(true))) return false
        ensureIframeExists()

        const ready = iframeReady
        if (!(cmdline_iframe as any).ready) await Promise.race([ready, new Promise((_, reject) => setTimeout(reject, deadline - Date.now()))])
        if (ready !== iframeReady) return show(hidehover, deadline)

        /* Hide "hoverlink" pop-up which obscures command line
         *
         * Inspired by VVimpulation: https://github.com/amedama41/vvimpulation/commit/53065d015d1e9a892496619b51be83771f57b3d5
         */
        logger.debug("commandline_content show()")
        if (hidehover) {
            const a = window.document.createElement("A")
            ;(a as any).href = ""
            document.body.appendChild(a)
            a.focus({ preventScroll: true })
            document.body.removeChild(a)
        }

        cmdline_iframe.inert = false
        hud.show(cmdline_iframe)

        resizeIframe()
        const frameDocument = cmdline_iframe.contentWindow.document
        frameDocument.addEventListener("tridactyl-close-commandline", hide_and_blur)
        resizeObserver.observe(frameDocument.body)
        return true
    } catch (e) {
        // Note: We can't use cmdline_logger.error because it will try to log
        // the error in the commandline, which we can't show!
        // cmdline_logger.error(e)
        console.error(e)
    }
}

export function hide() {
    try {
        if (!cmdline_iframe.isConnected) return
        // cmdline_iframe.removeAttribute("popover")
        hud.hide(cmdline_iframe)
        cmdline_iframe.inert = true
        resizeObserver.disconnect()

        // cmdline_iframe.classList.add("hidden")
        // cmdline_iframe.style.setProperty("display", "none", "important")
        remove_iframe_translation()
        customCompletions.hide()

        if (contentState.pseudo_mode === "ex")
            contentState.pseudo_mode = ""

        // Macros don't record cmdline functions (ex. namespace)
        // If a command opens it, we must also close it
        macros.setFinalCmdlnState(false)
    } catch (e) {
        // Using cmdline_logger here is OK because cmdline_logger won't try to
        // call hide(), thus we avoid the recursion that happens for show() and
        // focus()
        cmdline_logger.error(e)
    }
}

export function blur() {
    try {
        hud.blur(cmdline_iframe)
        // cmdline_iframe.blur()
    } catch (e) {
        // Same as with hide(), it's ok to use cmdline_logger here
        cmdline_logger.error(e)
    }
}

export function hide_and_blur() {
    hide()
    blur()
}

// TODO: HUD-ify executeWithoutCommandLine
// (which may be fine actually, haven't checked!    )
export function executeWithoutCommandLine(fn) {
    let parent
    if (cmdline_iframe && cmdline_iframe.isConnected) {
        parent = cmdline_iframe.parentNode
        parent.removeChild(cmdline_iframe)
    }
    let result
    try {
        result = fn()
    } catch (e) {
        cmdline_logger.error(e)
    }
    if (parent) {
        makeIframe()
        parent.appendChild(cmdline_iframe)
    }
    return result
}

/**
 * Move the command line above or below rect if it would otherwise cover it.
 *
 * @returns false if that puts the input off screen, i.e. rect is too close to the edge of the window
 */
export function move_to_reveal(rect: DOMRect): boolean {
    const currentTranslation = (cmdline_iframe.style.translate || "0px 0px").split(" ")
    const currentX = currentTranslation ? parseFloat(currentTranslation[0]) : 0
    const currentY = (currentTranslation ? parseFloat(currentTranslation[1]) : 0) || 0 // "0px 0px" abbreviates to "0px" so this ends up being NaN
    const iframeRect = cmdline_iframe?.getBoundingClientRect?.()
    if (!iframeRect) return true
    iframeRect.x -= currentX
    iframeRect.y -= currentY

    if (iframeRect.right < rect.x || iframeRect.x > rect.right || iframeRect.bottom < rect.y || iframeRect.y > rect.bottom) {
        remove_iframe_translation()
        return true
    }

    // Themes can put the input above or below the completions
    const input = cmdline_iframe.contentDocument
        ?.querySelector("#command-line-holder")
        ?.getBoundingClientRect()
    // Closed, or not loaded yet
    if (!iframeRect.height || !input) {
        remove_iframe_translation()
        return true
    }
    const inputAtTop = input.top + input.height / 2 < iframeRect.height / 2

    const fitsAbove = rect.y >= iframeRect.height
    const fitsBelow = window.innerHeight - rect.bottom >= iframeRect.height
    const moveAbove = rect.y - iframeRect.bottom
    const moveBelow = rect.bottom - iframeRect.y

    // If it doesn't fit on either side, let the completions go off screen rather than the input
    let above = !inputAtTop
    if (fitsAbove && fitsBelow) above = Math.abs(moveAbove) < Math.abs(moveBelow)
    else if (fitsAbove || fitsBelow) above = fitsAbove

    const move = above ? moveAbove : moveBelow
    cmdline_iframe.style.translate = `0px ${move}px`

    const inputTop = iframeRect.y + move + input.top
    return inputTop >= 0 && inputTop + input.height <= window.innerHeight
}

export function remove_iframe_translation() {
    if (cmdline_iframe)
        cmdline_iframe.style.translate = "0px 0px"
}

export {
    get_custom_completion,
    custom_completion_callback,
} from "@src/content/completions_content"

import * as SELF from "@src/content/commandline_content"
import { acceptExCmd } from "@src/lib/controller"
import { ExCommand } from "@src/lib/excmd"
import { guarded } from "@src/lib/keyseq"
Messaging.addListener("commandline_content", Messaging.attributeCaller(SELF))
