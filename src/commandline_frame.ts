/** # Command line functions
 *
 * This file contains functions to interact with the command line.
 *
 * If you want to bind them to keyboard shortcuts, be sure to prefix them with "ex.". For example, if you want to bind control-p to `prev_completion`, use:
 *
 * ```
 * bind --mode=ex <C-p> ex.prev_completion
 * ```
 *
 * Note that you can also bind Tridactyl's [editor functions](/static/docs/modules/_src_lib_editor_.html) in the command line.
 *
 * Contrary to the main tridactyl help page, this one doesn't tell you whether a specific function is bound to something. For now, you'll have to make do with `:bind` and `:viewconfig`.
 *
 * @packageDocumentation
 */
/** ignore this line */

/** Script used in the commandline iframe. Communicates with background. */

import * as SELF from "@src/commandline_frame"
import { CompletionSourceFuse } from "@src/completions"
import { AproposCompletionSource } from "@src/completions/Apropos"
import { AutocmdCompletionSource } from "@src/completions/Autocmd"
import { BindingsCompletionSource } from "@src/completions/Bindings"
import {
    BmarkCompletionSource,
    BookmarkFolderCompletionSource,
} from "@src/completions/Bmark"
import { CompositeCompletionSource } from "@src/completions/Composite"
import { ContainerCompletionSource } from "@src/completions/Container"
import { DialogCompletionSource } from "@src/completions/Dialog"
import { ExcmdCompletionSource } from "@src/completions/Excmd"
import { ExtensionsCompletionSource } from "@src/completions/Extensions"
import { FileSystemCompletionSource } from "@src/completions/FileSystem"
import { FindCompletionSource } from "@src/completions/Find"
import { GotoCompletionSource } from "@src/completions/Goto"
import { GuisetCompletionSource } from "@src/completions/Guiset"
import { GlossaryCompletionSource } from "@src/completions/Glossary"
import { HelpCompletionSource } from "@src/completions/Help"
import { HistoryCompletionSource } from "@src/completions/History"
import { PreferenceCompletionSource } from "@src/completions/Preferences"
import { RssCompletionSource } from "@src/completions/Rss"
import { SessionsCompletionSource } from "@src/completions/Sessions"
import { SettingsCompletionSource } from "@src/completions/Settings"
import { BufferCompletionSource } from "@src/completions/Tab"
import { TabAllCompletionSource } from "@src/completions/TabAll"
import { ThemeCompletionSource } from "@src/completions/Theme"
import { TabHistoryCompletionSource } from "@src/completions/TabHistory"
import { WindowCompletionSource } from "@src/completions/Window"
import { ProxyCompletionSource } from "@src/completions/Proxy"
import { CustomCompletionSource } from "@src/completions/Custom"
import { contentState } from "@src/content/state_content"
import { theme } from "@src/content/styling"
import { expandAbbreviation, getCommandlineFns } from "@src/lib/commandline_cmds"
import * as tri_editor from "@src/lib/editor"
import "@src/lib/DANGEROUS-html-tagged-template"
import Logger from "@src/lib/logging"
import * as Messaging from "@src/lib/messaging"
import "@src/lib/number.clamp"
import * as genericParser from "@src/parsers/genericmode"
import * as perf from "@src/perf"
import state, * as State from "@src/state"
import * as R from "ramda"
import {
    MinimalKey,
    minimalKeyFromKeyboardEvent,
    guarded,
} from "@src/lib/keyseq"
import { TabGroupCompletionSource } from "@src/completions/TabGroup"
import { ProfileCompletionSource } from "@src/completions/Profile"
import { ownTab, browserBg, pretendToBeTab } from "@src/lib/webext"

/** @hidden **/
const logger = new Logger("cmdline")

/** @hidden **/
const commandline_state = {
    activeCompletions: undefined as CompletionSourceFuse[],
    clInput: window.document.getElementById(
        "tridactyl-input",
    ) as HTMLTextAreaElement,
    clear,
    cmdline_history_position: 0,
    completionsDiv: window.document.getElementById("completions"),
    fns: undefined as ReturnType<typeof getCommandlineFns>,
    getCompletion,
    getCompletions: () =>
        (commandline_state.activeCompletions || []).flatMap(source =>
            source.visibleCompletions(),
        ),
    getActiveCompletionSource,
    history,
    /** @hidden
     * This is to handle Escape key which, while the cmdline is focused,
     * ends up firing both keydown and input listeners. In the worst case
     * hides the cmdline, shows and refocuses it and replaces its text
     * which could be the prefix to generate a completion.
     * tl;dr TODO: delete this and better resolve race condition
     */
    isVisible: false,
    keyEvents: new Array<MinimalKey>(),
    initialClInputValue: "",
    refresh_completions,
    resolveCloseWaiters,
    state,
    custom_callback,
    movable: false,
}

// Click a completion cell to copy its contents to the clipboard
commandline_state.completionsDiv.addEventListener("click", e => {
    let t = e.target as HTMLElement
    if (t.classList.contains("cellContent")) t = t.parentElement
    if (t.tagName === "TD" && t.textContent) {
        Messaging.message("excmd_background", "yank", t.textContent.trim())
    }
})

// TODO: Do something clever about pretending to be other tabs?
// (or don't do it at all)
// theme() uses webext's ownTab but we pretend to be a different tab
// so theme that again instead of theming the popup cmdline :(
// I've really kludged it all now

// first theming of commandline iframe
// Avoid a flash of default theme by hiding everything initially
document.documentElement.style.opacity = "0"
theme(document.querySelector(":root"))
.then(() => {
    document.documentElement.style.removeProperty("opacity")

    // Sometimes the cli would sometimes be off by a fraction of pixel here
    // Maybe something to do with adding a border?
    // Anyway, just set the scroll to 0 to fix it.
    setTimeout(() => {
        document.documentElement.scrollTop = 0
        document.documentElement.scrollLeft = 0
    })
})

// if we use a popup, we don't want to message the cmdline's tab but whichever tab it's meant to control
let messageTab = Messaging.messageOwnTab
let popupTabTarget

// Popup cmdline broke at some point! Would quite like to fix that!
export function asPopup(forTab = -1, trailspace = true, str = "") {
    if (forTab !== -1) popupTabTarget = forTab

    // would this be foolsih (almost certainly, yes)
    // with this you shouldn't need to use messageTab over messageOwnTab
    // this makes :tab show the right completions
    // :tab also simply won't work when you select one though oops
    Messaging.setTabId(forTab)
    pretendToBeTab(forTab)

    // do i want to let it work for any old tab?
    browserBg.windows.onFocusChanged.addListener(windowId => {
        ownTab(false).then(tab => {
            // Kinda feeling this tbh (but it's harder to test rn)
            if (windowId !== tab.windowId) {
                // window.close()
            }
        })
    })

    /*
    browserBg.tabs.onActivated.addListener(activeInfo => {
        console.log("changed tab...")
        ownTabId().then(thisTabId => {
            if (activeInfo.tabId === thisTabId) {
                popupTabTarget = activeInfo.previousTabId
            } else {
                popupTabTarget = activeInfo.tabId
                browserBg.tabs.get(activeInfo.tabId)
                .then(t => {
                    console.log("focused url: " + t.url)
                    // i'm not sure i even want it to live if focus changes at all
                    if (t.url === window.location.href) window.close()
                })
            }
        })
    })
    */
    commandline_state.fns["popup_hide_and_clear"] = () => window.close()

    commandline_state.fns["popup_accept_line"] = () => {
        const commandPromise = commandline_state.fns["accept_line"]()
        // window.close()
        ownTab().then(tab => {
            browserBg.tabs.update(tab.id as number, { active: true })
            browserBg.windows.update(tab.windowId as number, { focused: true })
        })
        // will this work at all
        commandPromise.then(() => window.close())
    }
    // commandline_state.fns["accept_line"] = async () => {
    //     commandline_state.fns["accept_line"]().then(() => window.close())
    // }
    messageTab = (type, command, args) =>
        Messaging.messageTab(popupTabTarget, type, command, args)

    Messaging.addListener("controller_content", (message, _sender, _sendResponse) => {
        if (message.command === "acceptExCmd") {
            browserBg.tabs.get(popupTabTarget as number).then(tab => {
                browserBg.windows.update(tab.windowId, { focused: true })
                .then(() => browserBg.tabs.update(tab.id, { active: true }))
                .then(() => {
                    messageTab("controller_content", message.command, message.args)
                    window.close()
                })
            })
        } else {
            messageTab("controller_content", message.command, message.args)
            window.close()
        }
    })
    document.body.style.background = "var(--tridactyl-cmplt-bg)"

    // this accidentally opens the proper commandline if you use this on a working tab
    // though I'm not sure quite how - we're in a new window now aren't we?
    fillcmdline(str, trailspace, true)
    // focus()
    return true
}

// Unused. Probably will remain unused.
// I've removed the resize functions in favour of a resizeObserver.
// But I've instead put a resize observer in the content script so this is a theoretical backup.
export const resizeViaMessaging = (() => {
    let observing = false
    return function() {
        if (observing) return
        observing = true
        const resizeObserver = new ResizeObserver(() => {
            if (commandline_state.isVisible && !popupTabTarget) {
                messageTab("commandline_content", "show")
            }
        })
        resizeObserver.observe(document.body)
    }
})()

/** @hidden
 * This is a bit loosely defined at the moment.
 * Should work so long as there's only one completion source per prefix.
 */
function getActiveCompletionSource(): CompletionSourceFuse | undefined {
    if (!commandline_state.activeCompletions) return undefined

    return commandline_state.activeCompletions.filter(
        ({ state, completion }) =>
            state === "normal" && completion !== undefined,
    )[0]
}

/** @hidden **/
function getCompletion(args_only = false): string | undefined {
    const activeSource = getActiveCompletionSource()
    if (!activeSource) return undefined
    return args_only ? activeSource.args : activeSource.completion
}

// This should get the messageListener working here
export { custom_completion_options } from "@src/completions/Custom"
// Perhaps not the best way to get callbacks working, but it does work
function custom_callback(callbackName: string) {
    getActiveCompletionSource()?.custom_callback(callbackName)
}

const completionSources = new Map<string, CompletionSourceFuse>()
/** @hidden **/
export function enableCompletions() {
    if (!commandline_state.activeCompletions) {
        commandline_state.activeCompletions = [
            AutocmdCompletionSource,
            FindCompletionSource,
            BindingsCompletionSource,
            BmarkCompletionSource,
            BookmarkFolderCompletionSource,
            TabAllCompletionSource,
            BufferCompletionSource,
            ExcmdCompletionSource,
            ThemeCompletionSource,
            TabHistoryCompletionSource,
            CompositeCompletionSource,
            ContainerCompletionSource,
            DialogCompletionSource,
            FileSystemCompletionSource,
            GotoCompletionSource,
            GuisetCompletionSource,
            GlossaryCompletionSource,
            HelpCompletionSource,
            AproposCompletionSource,
            HistoryCompletionSource,
            PreferenceCompletionSource,
            RssCompletionSource,
            SessionsCompletionSource,
            SettingsCompletionSource,
            TabGroupCompletionSource,
            ProfileCompletionSource,
            WindowCompletionSource,
            ExtensionsCompletionSource,
            ProxyCompletionSource,
            CustomCompletionSource,
        ]
            .map(constructorr => {
                try {
                    const src = new constructorr(commandline_state.completionsDiv)
                    completionSources.set(constructorr.name, src)
                    return src
                } catch (e) {}
            })
            .filter(c => c)

        const fragment = document.createDocumentFragment()
        commandline_state.activeCompletions.forEach(comp =>
            fragment.appendChild(comp.node),
        )
        commandline_state.completionsDiv.appendChild(fragment)
        logger.debug(commandline_state.activeCompletions)

    }
}

export function getCompletionSource(name: string) {
    return completionSources.get(name)
}
/* document.addEventListener("DOMContentLoaded", enableCompletions) */

/** @hidden **/
const noblur = () => setTimeout(() => {
    commandline_state.clInput.focus()
    if (document.activeElement === document.body) {
        messageTab("commandline_content", "focusIframe").then(() => {
            setTimeout(() => {
                // This fixes the inbox modal preventing CLI focus on app.discord.com
                commandline_state.clInput.focus()
            })
        })
    }
}, 0)

/** @hidden **/
const closeWaiters: (() => void)[] = []

/** @hidden **/
function waitForClose() {
    return new Promise<void>(resolve => closeWaiters.push(resolve))
}

/** @hidden **/
function resolveCloseWaiters() {
    closeWaiters.splice(0).forEach(resolve => resolve())
}

/** @hidden **/
export function focus() {
    function consumeBufferedPageKeys(bufferedPageKeys: string[]) {
        const clInputStillFocused =
            window.document.activeElement === commandline_state.clInput
        logger.debug(
            "stop_buffering_page_keys response received, bufferedPageKeys = ",
            bufferedPageKeys,
            "clInputStillFocused = " + clInputStillFocused,
        )
        if (bufferedPageKeys.length !== 0) {
            const currentClInputValue = commandline_state.clInput.value
            const initialClInputValue = commandline_state.initialClInputValue
            logger.debug(
                "Consuming buffered page keys",
                bufferedPageKeys,
                "initialClInputValue = " + initialClInputValue,
                "currentClInputValue = " + currentClInputValue,
            )
            // Native events are assumed to be character keydown events,
            // i.e. characters appended at the end of clInput.
            commandline_state.clInput.value =
                initialClInputValue +
                bufferedPageKeys.join("") +
                currentClInputValue.substring(initialClInputValue.length)
            // Update completion.
            clInputValueChanged()
        }
    }
    commandline_state.clInput.focus()

    // How does this happen? iframe not ready or something maybe?
    // happens somewhat frequently too.
    // Normally first retry fixes it
    // Somtimes it takes 5 retries. Like exactly 5, every time.
    // So it either: works immediately, works after 1 frame, or works after 5 frames
    // big shrug, i'm just going to leave this workaround in
    // No clue!
    if (document.activeElement !== commandline_state.clInput) {
        const retry = (attempts = 100) => {
            console.warn("cmdline_frame focus() failed; retrying, attempts left:", attempts)
            if (!commandline_state.isVisible || attempts === 0) {
                Messaging.messageOwnTab("stop_buffering_page_keys")
                console.warn("cmdline was hidden or we gave up trying to focus!")
                return
            }
            commandline_state.clInput.focus()
            if (document.activeElement === commandline_state.clInput) {
                console.warn("cmdline focus retry succeeded")

                commandline_state.clInput.removeEventListener("blur", noblur)
                commandline_state.clInput.addEventListener("blur", noblur)
                logger.debug(
                    "commandline_frame clInput focus(), activeElement is clInput: " +
                        (window.document.activeElement === commandline_state.clInput),
                )
                Messaging.messageOwnTab("stop_buffering_page_keys").then(
                    consumeBufferedPageKeys,
                )
                return
            }
            setTimeout(() => (retry(attempts - 1)))
        }
        setTimeout(retry)
        return
    }

    commandline_state.clInput.removeEventListener("blur", noblur)
    commandline_state.clInput.addEventListener("blur", noblur)
    logger.debug(
        "commandline_frame clInput focus(), activeElement is clInput: " +
            (window.document.activeElement === commandline_state.clInput),
    )
    Messaging.messageOwnTab("stop_buffering_page_keys").then(
        consumeBufferedPageKeys,
    )
}

/** @hidden **/
let HISTORY_SEARCH_STRING: string

/** @hidden
 * Command line keybindings
 **/
const keyParser = (keys: MinimalKey[]) =>
    genericParser.parser("exmaps", keys, false)
/** @hidden **/
let history_called = false
/** @hidden **/
let prev_cmd_called_history = false

let commandSession = { pending: 0, queue: [Promise.resolve()] }
const nativeInsertFallbacks = new Map<object, () => boolean>()

/** @hidden **/
commandline_state.clInput.addEventListener(
    "keydown",
    guarded(keyevent => {
        logger.debug(
            "commandline_frame clInput keydown event listener",
            keyevent,
        )
        const session = commandSession
        commandline_state.keyEvents.push(minimalKeyFromKeyboardEvent(keyevent))
        const response = keyParser(commandline_state.keyEvents)
        const [funcname, ...args] =
            typeof response.value === "string" &&
            response.value.startsWith("ex.")
                ? response.value.slice(3).split(/\s+/)
                : []
        const command =
            commandline_state.fns[funcname as keyof typeof commandline_state.fns]
        const nativeInsertFallback = nativeInsertFallbacks.get(command)
        const commandArgument = args.length
            ? args.join(" ")
            : nativeInsertFallback && keyevent.key.length === 1
              ? keyevent.key
              : undefined
        const insertCharacterNatively =
            args.length === 0 &&
            keyevent.key.length === 1 &&
            !(keyevent.altKey || keyevent.ctrlKey || keyevent.metaKey) &&
            session.pending === 0 &&
            nativeInsertFallback?.()
        if (response.isMatch && !insertCharacterNatively) {
            keyevent.preventDefault()
            keyevent.stopImmediatePropagation()
        } else {
            // Ideally, all keys that aren't explicitly bound to an ex command
            // should be bound to a "self-insert" command that would input the
            // key itself. Because it's not possible to generate events as if
            // they originated from the user, we can't do this, but we still
            // need to simulate it, in order to have history() work.
            prev_cmd_called_history = false
        }
        if (response.value) {
            commandline_state.keyEvents = []
            history_called = false
            if (insertCharacterNatively) return

            // If excmds start with 'ex.' they're coming back to us anyway, so skip that.
            // This is definitely a hack. Should expand aliases with exmode, etc.
            // but this whole thing should be scrapped soon, so whatever.
            if (funcname) {
                session.pending++

                session.queue[session.queue.length - 1].then(() => {
                    session.queue.push(
                        (async () => {
                            if (session === commandSession) await command(commandArgument)
                        })()
                            .catch((error): void => void logger.error(error))
                            .finally(() => session.pending--),
                    )
                    if (session === commandSession)
                        prev_cmd_called_history = history_called
                })
            } else {
                // Send excmds directly to our own tab, which fixes the
                // old bug where a command would be issued in one tab but
                // land in another because the active tab had
                // changed. Background-mode excmds will be received by the
                // own tab's content script and then bounced through a
                // shim to the background, but the latency increase should
                // be acceptable becuase the background-mode excmds tend
                // to be a touch less latency-sensitive.
                messageTab("controller_content", "acceptExCmd", [
                    response.value,
                    "commandline",
                ]).then(_ => (prev_cmd_called_history = history_called))
            }
        } else {
            commandline_state.keyEvents = response.keys
        }
    }),
    true,
)

let refreshQueue: Promise<void | void[]> = Promise.resolve()
export function refresh_completions(exstr: string) {
    const session = commandSession
    const result = refreshQueue.then(() =>
        session === commandSession ? refreshCompletions(exstr) : undefined,
    )
    refreshQueue = result.catch((): void => undefined)
    return result
}

function refreshCompletions(exstr: string) {
    const session = commandSession
    if (!commandline_state.activeCompletions) enableCompletions()
    let mayTranslateIframe = false
    let shouldRefresh = false
    // We can't use the regular logging mechanism because the user is using the command line.
    return Promise.all(
        commandline_state.activeCompletions.map(comp =>
            comp
                .filter(exstr)
                .then(() => {
                    // It looks like commandline_content's resizeObserver has a ~1 frame delay perhaps?
                    // which is usually fine but can make the commandline flicker when completions move
                    // if (comp.shouldRefresh()) {
                    //     messageTab("commandline_content", "resize_iframe")
                    // }
                    shouldRefresh ||= comp.shouldRefresh()
                    mayTranslateIframe ||= comp.mayMoveIframe()
                })
                // .then(() => {
                //     if (comp.shouldRefresh()) {
                //         return resizeArea()
                //     }
                // })
                .catch(err => console.error(err)),
        ),
    )
    .then(r => {
        if (session === commandSession) {
            if (shouldRefresh)
                messageTab("commandline_content", "resize_iframe")

            if (commandline_state.movable && !mayTranslateIframe)
                messageTab("commandline_content", "remove_iframe_translation")

            commandline_state.movable = mayTranslateIframe
        }
        return r
    })
}

/** @hidden **/
let onInputPromise: Promise<void | void[]> = Promise.resolve()
const COMPLETION_THROTTLE_MS = 50
let completionTimer: ReturnType<typeof setTimeout>
let lastCompletionStarted = -Infinity
/** @hidden **/
commandline_state.clInput.addEventListener("input", () => {
    logger.debug("commandline_frame clInput input event listener")
    clInputValueChanged()
})

/** @hidden **/
async function updateCompletions(exstr: string, session = commandSession) {
    lastCompletionStarted = performance.now()
    await onInputPromise
    if (session !== commandSession) return
    if (exstr !== commandline_state.clInput.value) {
        contentState.cmdline_filter = exstr
        return
    }

    onInputPromise = refresh_completions(exstr)
    onInputPromise.then(() => {
        contentState.cmdline_filter = exstr
    })
}

/** @hidden **/
function clInputValueChanged() {
    // clear_completions_limit()
    const exstr = commandline_state.clInput.value
    const session = commandSession
    contentState.current_cmdline = exstr
    contentState.cmdline_filter = ""
    // Run immediately when idle, otherwise retain one trailing refresh.
    clearTimeout(completionTimer)
    const delay =
        COMPLETION_THROTTLE_MS - (performance.now() - lastCompletionStarted)
    if (delay <= 0) void updateCompletions(exstr, session)
    else
        completionTimer = setTimeout(
            () =>
                void updateCompletions(
                    commandline_state.clInput.value,
                    session,
                ),
            delay,
        )
}

/** @hidden **/
let cmdline_history_current = ""

/** @hidden
 * Clears the command line.
 * If you intend to close the command line after this, set evlistener to true in order to enable losing focus.
 *  Otherwise, no need to pass an argument.
 */
export function clear(evlistener = false) {
    if (evlistener) {
        commandSession = { pending: 0, queue: [Promise.resolve()] }
        clearTimeout(completionTimer)
        lastCompletionStarted = -Infinity
        prev_cmd_called_history = false
        commandline_state.clInput.removeEventListener("blur", noblur)
    }
    commandline_state.clInput.value = ""
    commandline_state.cmdline_history_position = 0
    cmdline_history_current = ""
}
commandline_state.clear = clear

/** @hidden **/
async function history(n: number) {
    history_called = true

    if (!prev_cmd_called_history) {
        HISTORY_SEARCH_STRING = commandline_state.clInput.value
    }

    // Check for matches in history, removing duplicates
    const matches = R.reverse(
        R.uniq(R.reverse(await State.getAsync("cmdHistory"))),
    ).filter(key => key.startsWith(HISTORY_SEARCH_STRING))
    if (commandline_state.cmdline_history_position === 0) {
        cmdline_history_current = commandline_state.clInput.value
    }
    let clamped_ind =
        matches.length + n - commandline_state.cmdline_history_position
    clamped_ind = clamped_ind.clamp(0, matches.length)

    const pot_history = matches[clamped_ind]
    commandline_state.clInput.value =
        pot_history === undefined ? cmdline_history_current : pot_history

    // if there was no clampage, update history position
    // there's a more sensible way of doing this but that would require more programmer time
    if (
        clamped_ind ===
        matches.length + n - commandline_state.cmdline_history_position
    )
        commandline_state.cmdline_history_position =
            commandline_state.cmdline_history_position - n
}
commandline_state.history = history

/** @hidden **/
export function fillcmdline(
    newcommand?: string,
    trailspace = true,
    ffocus = true,
    wait = false,
) {
    logger.debug(
        "commandline_frame fillcmdline(newcommand = " +
            newcommand +
            " trailspace = " +
            trailspace +
            " ffocus = " +
            ffocus +
            ")",
    )
    if (trailspace) commandline_state.clInput.value = newcommand + " "
    else commandline_state.clInput.value = newcommand
    commandline_state.initialClInputValue = commandline_state.clInput.value
    commandline_state.isVisible = true

    messageTab("commandline_content", "show")
    clear_completions_limit()

    const closed = wait ? waitForClose() : undefined
    let result = Promise.resolve([])

    // Focus is lost for some reason.
    if (ffocus) {
        focus()
        result = refresh_completions(commandline_state.clInput.value)
    }
    return wait ? result.then(() => closed) : result
}

/** @hidden **/
export function getContent() {
    return commandline_state.clInput.value
}

/** @hidden **/
export function editor_function(fn_name: keyof typeof tri_editor, ...args: string[]) {
    let result = Promise.resolve([])
    if (tri_editor[fn_name]) {
        tri_editor[fn_name](commandline_state.clInput, ...args)
        result = refresh_completions(commandline_state.clInput.value)
    } else {
        // The user is using the command line so we can't log message there
        // logger.error(`No editor function named ${fn_name}!`)
        console.error(`No editor function named ${fn_name}!`)
    }
    return result
}

export function getLocation() {
    return Messaging.messageOwnTab("excmd_content", "getlocation")
}

let knownCompletionHeight = 0
/**
 * Try to limit the number of displayed options to make the given rect visible below the iframe.
 *
 * Works alright except for quakelight-likes where
 * the completions are above the input but the iframe is at the top.
 *
 * Could try figuring out if the iframe's position is set with top:... or bottom:...
 * easier said than done.
 *
 *
 * @param rect a clientRect in the iframe's coordinate space
 * @returns void or a scroll value that would reveal the given rect
 */
export function completions_limit_to_reveal(rect, topAnchor = false) {
    const inpRect = document.querySelector("#command-line-holder").getBoundingClientRect()
    const compRect = document.querySelector("#completions").getBoundingClientRect()

    const overlapsCliInput = !(
        inpRect.top > rect.bottom ||
        inpRect.bottom < rect.top ||
        inpRect.left > rect.right ||
        inpRect.right < rect.left
    )

    if (!compRect) {
        return overlapsCliInput ? inpRect.height : 0
    }

    const anOpt = document.querySelector("#completions>div:not(.hidden) .option")
    const optRect = anOpt?.getClientRects()[0]
    const optionHeight = optRect?.height || knownCompletionHeight
    knownCompletionHeight = optionHeight || knownCompletionHeight

    if (!optionHeight) return

    const compsAbove = compRect.top < inpRect.top

    // Most themes either have iframe at the bottom
    // or have completions below the input
    // if a theme's iframe is top-anchored and has completions above input
    // that needs slightly different logic
    // figuring out whether the iframe is top-anchored is the hard part
    if (!topAnchor || !compsAbove) {
        // May want to also account for any gap between input and completions div
        const allowedOpts = compsAbove
            ? Math.floor((compRect.bottom - rect.bottom) / optionHeight)
            : Math.floor((rect.top - compRect.top) / optionHeight)

        // if allowedOpts is negative...
        // compsAbove: rect is below the completions div
        // comps below: rect is above completions div
        //  - in that case, you wouldn't need to limit?
        if (allowedOpts < 0 && !compsAbove) {
            clear_completions_limit()
            if (overlapsCliInput) {
                // Try to scroll past the cli
                // What if it makes more sense to scroll up?
                return inpRect.height
            } else {
                return 0
            }
        }

        if (allowedOpts < 2) {
            // Show at least 1 completion & try to scroll to reveal rect
            completions_limit(1, true)
            return 2 * optionHeight + inpRect.height
        }

        // Subtract 1 in case a header obscures the rect
        completions_limit(allowedOpts - 1)
        return 0
    }

    // Top-anchored themes with completions above input (quakelight)
    const allowedOpts = Math.floor(rect.top / optionHeight) - 1

    // Negative in this case means what?
    // rect is above the iframe... shouldn't matter?
    if (allowedOpts < 0) {
        return clear_completions_limit()
    }

    if (allowedOpts < 2) {
        completions_limit(1, true)
        return 2 * optionHeight + inpRect.height
    }

    completions_limit(allowedOpts - 1)
    return 0
}

// Set the maximum number of visibile options up to 20
// By default max is 20 from commandline.css
// Themes are able to overwrite that so this could cause unexpected behaviour
export function completions_limit(maxOptions = 20, hideHeaders = false) {
    if (maxOptions >= 20) {
        return clear_completions_limit()
    }

    maxOptions = Math.max(maxOptions, 0)
    const min = Math.min(maxOptions, 10)

    let style = document.querySelector("#options-limit")
    if (!style) {
        style = document.createElement("style")
        style.id = "options-limit"
        document.head.appendChild(style)
    }

    // Despite being multiples of --option-height this seems to throw the div out of alignment
    const newRule = `:root #completions > div {
        max-height: calc(${maxOptions} * var(--option-height)) !important;
        min-height: calc(${min} * var(--option-height)) !important;
    }
    ${ hideHeaders
        ? `:root #completions .sectionHeader {
                display: none !important;
            }`
        : ""}`

    // Keep highlighted option visible
    if (style.textContent !== newRule) {
        style.textContent = newRule
        document.querySelector(".option.focused")?.scrollIntoView()
    }
}

export function clear_completions_limit() {
    document.querySelector("#options-limit")?.remove()
}

Messaging.addListener("commandline_frame", Messaging.attributeCaller(SELF))
logger.debug("Added commandline_frame message listener")

/** @namespace */
export const commandlineFns = getCommandlineFns(commandline_state)
commandline_state.fns = commandlineFns
nativeInsertFallbacks.set(
    commandline_state.fns.insert_character_or_completion,
    () => {
        if (getCompletion()) return false
        expandAbbreviation(commandline_state.clInput)
        return true
    },
)
Messaging.addListener(
    "commandline_cmd",
    Messaging.attributeCaller(commandline_state.fns),
)

// Listen for statistics from the commandline iframe and send them to
// the background for collection. Attach the observer to the window
// object since there's apparently a bug that causes performance
// observers to be GC'd even if they're still the target of a
// callback.
window["tri"] = Object.assign(window.tri || {}, {
    perfObserver: perf.listenForCounters(),
})

Messaging.messageOwnTab("commandline_frame_ready_to_receive_messages", window.name)

let topWindowTriCaller = null
let topWindowTriCallerSync = null
export function setTopWindowTriAttributeCaller(setthis: (type: string, command: string, ...args) => unknown, sync?: boolean) {
    if (sync)
        topWindowTriCallerSync = setthis
    else
        topWindowTriCaller = setthis
}

/* eslint-disable @typescript-eslint/no-unsafe-call */
// Returns a promise which resolves when the function call is complete, but not with the function's return value
// (because then we'd need to clone the result into this window which isn't really necessary)
export function topWindowTriCall(type, command, ...args) {
   return topWindowTriCaller?.(type, command, ...args)
}

// No return value, doesn't wait for function calls to resolve
// Naturally then this is best used to call synchronous functions or async functions you don't need to await
export function topWindowTriCallSync(type, command, ...args) {
   return topWindowTriCallerSync?.(type, command, ...args)
}
/* eslint-enable @typescript-eslint/no-unsafe-call */

window["tri"]["commandline_frame"] = SELF
