import { parser as exmode_parser } from "@src/parsers/exmode"
import { getExCmds } from "@src/lib/controller"
import * as messaging from "@src/lib/messaging"
import { activeTab, activeTabId } from "@src/lib/webext"
import * as logging from "@src/lib/logging"
import * as toast from "@src/background/toast_background"

const logger = new logging.Logger("macros")

const macros = new Map<string, string[]>()

const macro_state = {
    recordingToRegister: null,
    runningFromRegisters: [], // macro execution may be nested
    // Whether to show the cmdline after the macro is finished & what to put in it
    macroFillCmdline: {
        show: false,
        cmd: null, // Excmd which will be used to open/fill the cmdline
        args: [],
    },
}

async function executeExstr(exstr: string) {
    const [func, args] = exmode_parser(exstr, getExCmds())

    return await (
        func
            ? Promise.resolve(func(...args))
            : messageContent("executeExstr", exstr)
    )
    .catch(e => logger.error("in macro executeExstr:", e))
    .finally(() => true) // error handling...
    // if tridactyl isn't ready/can't be ready in a tab
    // message will throw a no receiving end error
    // but we don't want to get stuck waiting for this
}

async function messageContent(command: string, ...args: string[]) {
    return await messaging.messageActiveTab("macros_content", command, args)
}

export function getMacro(register: string) {
    return macros.get(register) || []
}

export function setMacro(register: string, commands: string[]) {
    macros.set(register, commands)
}

export function isPlaying() {
    return macro_state.runningFromRegisters.length > 0
}

export function isRecording() {
    return macro_state.recordingToRegister
}

export function record(register: string) {
    // Avoid infinite macro recursion (don't record a macro that's already running)
    if (macro_state.runningFromRegisters.includes(register)) return
    macro_state.recordingToRegister = register
    macro_state.macroFillCmdline = { show: false, cmd: null, args: [] }
    macros.set(register, [])

    toast.setGlobalStatusToast("MacrosToast", "recording @" + register)
}

export function recordEnd(explicitShowCli = false) {
    const reg = macro_state.recordingToRegister
    if (!reg || macro_state.runningFromRegisters.length) return

    if (macro_state.macroFillCmdline.show || explicitShowCli) {
        if (!macro_state.macroFillCmdline.cmd)
            macro_state.macroFillCmdline.cmd = "fillcmdline_notrail"
        macros.get(reg).push(macro_state.macroFillCmdline.cmd + " " + macro_state.macroFillCmdline.args.join(" "))
    }

    macro_state.recordingToRegister = null
    macro_state.macroFillCmdline = { show: false, cmd: null, args: [] }

    toast.clearGlobalStatusToast("MacrosToast")
}

// Set from within relevant excmds
// lets `:composite ... | fillcmdline` or `:js tri.excmds.fillcmdline` work with `:macrorecord --endWithCliOpen`
export function setFinalCmdlnState(show: boolean, cmd?: string, str?: string) {
    if (!macro_state.recordingToRegister) return
    macro_state.macroFillCmdline.show = show
    if (cmd)
        macro_state.macroFillCmdline.cmd = cmd
    if (str)
        macro_state.macroFillCmdline.args = [str]
}

/**
 * Push an excmd to the macro register currently being recorded to.
 *
 * :macrorecord, :fillcmdline, :hidecmdline & :showcmdline are ignored
 */
export function pushExstr(exstr: string) {
    if (macro_state.recordingToRegister)
        macros.get(macro_state.recordingToRegister).push(exstr)
}

export async function play(register: string, times: number | string = 1) {
    // Avoid infinite macro recursion (don't run a macro that's already running)
    if (macro_state.runningFromRegisters.includes(register))
        return

    const commands = getMacro(register)

    if (!commands || commands.length === 0) return

    times = typeof times === "string" ? Number(times) : times

    macro_state.runningFromRegisters.push(register)

    // Tab listeners and deferred promises to avoid issues like :tabopen
    // where we must wait for the new tab to load before trying the next command
    // or something like :hint, then closing the tab instead of finishing hinting
    // where we'd get stuck waiting for the :hint to resolve

    let activeId = await activeTabId()
    let activeClosedDeferred = (Promise as any).withResolvers()

    const onActiveTabClosed = closedId => {
        if (activeId === closedId) {
            activeClosedDeferred.resolve(true)
            activeClosedDeferred = (Promise as any).withResolvers()
        }
    }

    let activeReadyDeferred = (Promise as any).withResolvers()
    let activeReady = true

    const awaitTabReady = () => {
        activeTab().then(({ status }) => {
            if (status === "complete") {
                activeReadyDeferred.resolve(true)
                activeReady = true
            } else if (activeReady) {
                activeReadyDeferred = (Promise as any).withResolvers()
                activeReady = false
            }
        })
    }

    browser.tabs.onRemoved.addListener(onActiveTabClosed)
    browser.tabs.onUpdated.addListener(awaitTabReady)

    while (times > 0) {
        --times
        for (const exstr of commands) {
            activeId = await activeTabId()
            const activeBefore = await activeTab()
            activeId = activeBefore.id

            if (activeBefore.status !== "complete") {
                activeReady = false
                activeReadyDeferred = (Promise as any).withResolvers()
                await activeReadyDeferred.promise
            }

            await Promise.race([
                executeExstr(exstr),
                activeClosedDeferred.promise,
            ])
        }
    }

    browser.tabs.onRemoved.removeListener(onActiveTabClosed)
    browser.tabs.onUpdated.removeListener(awaitTabReady)

    macro_state.runningFromRegisters.splice(macro_state.runningFromRegisters.lastIndexOf(register), 1)
}
