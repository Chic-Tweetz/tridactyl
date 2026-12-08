import * as Completions from "@src/completions"
import * as config from "@src/lib/config"
import * as Binding from "@src/lib/binding"
import { formatExProgram } from "@src/lib/excmd"
import { getCompletionSource } from "@src/commandline_frame"
import { ExcmdCompletionSource } from "@src/completions/Excmd"

const modeDescriptions = new Map([
    ["normal", "Default mode"],
    ["ignore", "Almost all keys passed through to web pages except these binds"],
    ["insert", "Editing text"],
    ["input", "Bindings after `gi` focuses a text field"],
    ["ex", "Command line binds"],
    ["hint", "Binds accessible during hint mode"],
    ["visual", "Text selection outside insert mode"],
    ["browser", "Binds accessible everywhere, including while pages load. NB: some caveats, see :help bind"],
])

class BindingsCompletionOption extends Completions.CompletionOptionHTML
    implements Completions.CompletionOptionFuse {
    public fuseKeys = []

    constructor(
        public value: string,
        binding: { name: string; value: string; mode: string },
    ) {
        super()
        this.html = html`<tr class="BindingsCompletionOption option">
            <td class="name">${binding.name}</td>
            <td class="content">${binding.value}</td>
            <td class="type">${binding.mode}</td>
        </tr>`
    }
}

export class BindingsCompletionSource extends Completions.CompletionSourceFuse {
    public options: BindingsCompletionOption[]

    constructor(private _parent) {
        super(
            ["bind", "unbind", "bindurl", "unbindurl", "reset", "reseturl", "modeinherit"],
            "BindingsCompletionSource",
            "Bindings",
        )

        this._parent.appendChild(this.node)
    }

    public async filter(exstr: string) {
        this.lastExstr = exstr
        let options = ""
        let [prefix, query] = this.splitOnPrefix(exstr)
        const args = query ? query.split(/\s+/) : []
        let configName = "nmaps"
        let modeName = "normal"
        let urlPattern: string = null

        // Hide self and stop if prefixes don't match
        if (prefix) {
            // Show self if prefix and currently hidden
            if (this.state === "hidden") {
                this.state = "normal"
            }
        } else {
            this.state = "hidden"
            return
        }
        prefix = this.canonicalisePrefix(prefix)

        this.deselect()

        // url pattern is mandatory: bindurl, unbindurl, reseturl
        if (prefix.trim().endsWith("url")) {
            urlPattern = args.length > 0 ? args.shift() : ""
            options += urlPattern ? urlPattern + " " : ""

            if (args.length === 0) {
                const patterns = config.get("subconfigs")
                this.options = Object.keys(patterns)
                    .filter(pattern => pattern.startsWith(urlPattern))
                    .sort()
                    .map(
                        pattern =>
                            new BindingsCompletionOption(pattern, {
                                name: pattern,
                                value: "",
                                mode: "URL Pattern",
                            }),
                    )

                return this.updateChain()
            }
        }

        if (prefix.startsWith("modeinherit")) {
            const hasForceFlag = args[0] === "--force" || args[0] === "-f"
            const inheritArgPos = hasForceFlag ? 3 : 2

            if (args.length === inheritArgPos) {
                Binding.updateModesWithUserConfig()
                const modeStr = args[inheritArgPos - 1].length > 1 ? args[inheritArgPos - 1] : ""
                this.options = Binding.getModes()
                    .filter(k => k.startsWith(modeStr))
                    .map(
                        name =>
                            new BindingsCompletionOption(
                                args[0] + " " + name,
                                {
                                    name,
                                    value: modeDescriptions.get(name),
                                    mode: "Mode Name",
                                },
                            ),
                    )
                return this.updateChain()
            }
            this.options = []
            return this.updateChain()
        }

        // completion maps mode
        if (args.length === 1 && args[0].startsWith("--m")) {
            const margs = args[0].split("=")
            if ("--mode".includes(margs[0])) {
                Binding.updateModesWithUserConfig()
                const modeStr = margs.length > 1 ? margs[1] : ""
                this.options = Binding.getModes()
                    .filter(k => k.startsWith(modeStr))
                    .map(
                        name =>
                            new BindingsCompletionOption(
                                options + "--mode=" + name,
                                {
                                    name,
                                    value: modeDescriptions.get(name),
                                    mode: "Mode Name",
                                },
                            ),
                    )
                return this.updateChain()
            }
        }

        if (args.length > 0 && args[0].startsWith("--mode=")) {
            const modeStr = args.shift()
            const mode = modeStr.replace("--mode=", "")

            modeName = mode
            if (Binding.maps2mode.has(mode + "maps")) {
                modeName = Binding.maps2mode.get(mode + "maps")
            }
            configName = Binding.mode2maps.get(modeName)
            options += `--mode=${modeName} `
        }

        if (!configName) {
            this.options = []
            return this.updateChain()
        }

        // Not using getURL because regex patterns don't necessarily match their strings
        // patterns starting with a ^ for instance
        const bindings = urlPattern
            ? config.get("subconfigs", urlPattern, configName)
            : config.get(configName as any)

        if (bindings === undefined) {
            this.options = []
            return this.updateChain()
        }

        // Show excmds if a keyseq has been typed and followed with a space
        // `:bind [--mode=modename] <keyseq> `
        if (args.length > 1 && !prefix.startsWith("un")) {
            const excmdQuery = args.slice(1).join(" ")
            let results
            // Might as well use composite completions too
            if (excmdQuery.startsWith("composite ")) {
                const compositeCompletions = getCompletionSource("CompositeCompletionSource") as ExcmdCompletionSource | undefined
                results = await compositeCompletions.optionsFromExstr(excmdQuery)
            } else {
                const excmdCompletions = getCompletionSource("ExcmdCompletionSource") as ExcmdCompletionSource | undefined
                results = await excmdCompletions.optionsFromExstr(excmdQuery)
            }

            this.options = results.options.map(o => new BindingsCompletionOption(
                options + args[0] + " " + o.value,
                {
                    name: o.value,
                    value: o.documentation,
                    mode: "ExCmd",
                }
            ))

            return this.updateChain()
        }

        query = args.join(" ").toLowerCase()
        this.options = Object.keys(bindings)
            .filter(x => x.toLowerCase().startsWith(query))
            .sort()
            .map(
                keystr =>
                    new BindingsCompletionOption(
                        options + keystr,
                        {
                            name: keystr,
                            value: formatExProgram(bindings[keystr]),
                            mode: `${configName} (${modeName})`,
                        },
                    ),
            )

        return this.updateChain()
    }

    updateChain() {
        // Options are pre-trimmed to the right length.
        this.options.forEach(option => (option.state = "normal"))

        // Call concrete class
        return this.updateDisplay()
    }
}
