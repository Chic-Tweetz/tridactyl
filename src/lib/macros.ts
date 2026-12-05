import { parser as exmode_parser } from "@src/parsers/exmode"
import { getExCmds } from "@src/lib/controller"
import * as State from "@src/state"
import state from "@src/state"

const macro_state = {
    recordingToRegister: null,
    recordingExcmds: [],
    runningFromRegisters: [], // macro execution may be nested
    // Whether to show the cmdline after the macro is finished & what to put in it
    macroFillCmdline: {
        show: false,
        cmd: null, // Excmd which will be used to open/fill the cmdline
        args: [],
    },
    registers: {},
}

const blacklistExcmdsExact = {
    "": ["macrorecord", "hidecmdline", "showcmdline", "hint"],
}

const blacklistExcmdsStartsWith = {
    "": ["fillcmdline"],
}

const blacklistNamespaces = [
    "hint",
]

async function getMacros() {
    return await State.getAsync("macros")
}

export async function getMacro(register: string) {
    return (await getMacros()).get(register) || []
}

export async function setMacro(register: string, commands: string[]) {
    const current = await getMacros()
    current.set(register, commands)
    state.macros = current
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
    macro_state.recordingExcmds = []
}

export function recordEnd(explicitShowCli = false) {
    const reg = macro_state.recordingToRegister
    if (!reg || macro_state.runningFromRegisters.length) return

    if (macro_state.macroFillCmdline.show || explicitShowCli) {
        if (!macro_state.macroFillCmdline.cmd)
            macro_state.macroFillCmdline.cmd = "fillcmdline_notrail"
        macro_state.recordingExcmds.push(macro_state.macroFillCmdline.cmd + " " + macro_state.macroFillCmdline.args.join(" "))
        macro_state.macroFillCmdline = { show: false, cmd: null, args: [] }
    }

    setMacro(reg, macro_state.recordingExcmds)

    macro_state.recordingToRegister = null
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
export function pushExstr(exstr: string, force = false) {
    if (!macro_state.recordingToRegister) return

    if (force) {
        macro_state.recordingExcmds.push(exstr)
        return
    }

    const [func, _a, _b, namespc] = exmode_parser(exstr, getExCmds())

    // Final cmdline state depends on whatever the last hide/show/fillcmdline command in the macro was
    // Instead of storing them all, just store one to put at the end of the macro
    // Use `:macrorecord --endWithCliOpen`
    // to avoid an implicit `:hidecmdline` finishing a macro
    if (
        func &&
        !blacklistNamespaces.some(ns => namespc === ns) &&
        !blacklistExcmdsExact[namespc].some(excmd => func === getExCmds()[namespc][excmd]) &&
        !blacklistExcmdsStartsWith[namespc].some(exPrefix => func.name.startsWith(exPrefix))
    )
        macro_state.recordingExcmds.push(exstr)
}

export async function play(register: string, times = 1) {
    // Avoid infinite macro recursion (don't run a macro that's already running)
    if (macro_state.runningFromRegisters.includes(register))
        return

    const commands = await getMacro(register)

    if (!commands) return

    const [notifyFn, notifyArgs] = exmode_parser("fillcmdline_tmp 3000 #Playing macro " + register, getExCmds())
    await notifyFn(...notifyArgs)

    macro_state.runningFromRegisters.push(register)
    let result

    while (times > 0) {
        --times
        for (const exstr of commands) {
            const deferred = (Promise as any).withResolvers()
            const [func, args] = exmode_parser(exstr, getExCmds())

            // Must wait for nested macros to finish
            // Otherwise, timeout lets us continue (for cmds like :hint which won't resolve until hinting is finished)
            const useTimeout = func !== getExCmds()[""]["macrorun"]
            if (!func) {
                macro_state.runningFromRegisters.splice(macro_state.runningFromRegisters.lastIndexOf(register), 1)
                throw new Error("no matching excmd found in macro: " + exstr)
            }

            result = Promise.resolve(func(...args))
            result
                .then(() => deferred.resolve(true))
                .catch(e => {
                    macro_state.runningFromRegisters.splice(macro_state.runningFromRegisters.lastIndexOf(register), 1)
                    throw e
                })

            if (useTimeout)
                setTimeout(() => deferred.resolve(true), 100)

            await deferred.promise
        }
    }

    macro_state.runningFromRegisters.splice(macro_state.runningFromRegisters.lastIndexOf(register), 1)
    return result
}
