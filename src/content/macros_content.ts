import * as messaging from "@src/lib/messaging"
import { parser as exmode_parser } from "@src/parsers/exmode"
import { getExCmds } from "@src/lib/controller"

const blacklistExcmdsExact = {
    "": ["macrorecord", "keyfeed", "hidecmdline", "showcmdline", "hint"],
}

const blacklistExcmdsStartsWith = {
    "": ["fillcmdline"],
}

const blacklistNamespaces = [
    "hint",
]

async function messageBg(command: string, ...args: any[]) {
    return await messaging.message("macros_background", command as any, ...args)
}

export async function getMacro(register: string) {
    return await (messageBg("get", register))
}

export async function isPlaying() {
    return await messageBg("isPlaying")
}

export async function isRecording() {
    return await messageBg("isRecording")
}

export async function record(register: string) {
    return await messageBg("record", register)
}

export async function recordEnd(explicitShowCli = false) {
    return await messageBg("recordEnd", explicitShowCli)
}

// Set from within relevant excmds
// lets `:composite ... | fillcmdline` or `:js tri.excmds.fillcmdline` work with `:macrorecord --endWithCliOpen`
export async function setFinalCmdlnState(show: boolean, cmd?: string, str?: string) {
    return await messageBg("setFinalCmdlnState", show, cmd, str)
}

/**
 * Push an excmd to the macro register currently being recorded to.
 *
 * :macrorecord, :fillcmdline, :hidecmdline & :showcmdline are ignored
 */
export async function pushExstr(exstr: string, force = false) {
    if (force) {
        return await messageBg("pushExstr", exstr)
    }

    const [func, args, _b, namespc] = exmode_parser(exstr, getExCmds())

    // Final cmdline state depends on whatever the last hide/show/fillcmdline command in the macro was
    // Instead of storing them all, just store one to put at the end of the macro
    // Use `:macrorecord --endWithCliOpen`
    // to avoid an implicit `:hidecmdline` finishing a macro
    if (
        func &&
        !blacklistNamespaces.some(ns => namespc === ns) &&
        !(blacklistExcmdsExact[namespc] || []).some(excmd => func === getExCmds()[namespc][excmd]) &&
        !(blacklistExcmdsStartsWith[namespc] || []).some(exPrefix => func.name.startsWith(exPrefix)) &&
        !(func === getExCmds()[""]["macroplay"] && args.length === 0) // deny :macroplay, allow :macroplay [reg]
    ) {
        return await messageBg("pushExstr", exstr)
    }
}
const listeners = {
    executeExstr,
}

messaging.addListener("macros_content", messaging.attributeCaller(listeners))

async function executeExstr(exstr: string) {
    console.log("macros_content executeExstr:", exstr)

    const [func, args] = exmode_parser(exstr, getExCmds())

    if (!func) {
        throw new Error("no matching excmd found in macro: " + exstr)
    }

    const deferred = (Promise as any).withResolvers()

    // in case the tab is closed (eg :tabclose)
    // causing the background play() to get stuck awaiting a response
    const beforeUnloadResolver = () => deferred.resolve(true)

    window.addEventListener("beforeunload", beforeUnloadResolver)

    Promise.resolve(func(...args)).then(() => {
        deferred.resolve(true)
        window.removeEventListener("beforeunload", beforeUnloadResolver)
    })

    return await deferred.promise
}

export async function play(register: string, times = "1") {
    return await messageBg("play", register, times)
}
