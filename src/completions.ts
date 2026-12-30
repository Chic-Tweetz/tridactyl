/*

Have an array of all completion sources. Completion sources display nothing if the filter doesn't match for them.

On each input event, call updateCompletions on the array. That will mutate the array and update the display as required.

How to handle cached e.g. buffer information going out of date?

Concrete completion classes have been moved to src/completions/.

*/

import Fuse from "fuse.js"
import * as aliases from "@src/lib/aliases"
import { backoff } from "@src/lib/patience"
import * as config from "@src/lib/config"
export { decodeUrlForDisplay } from "@src/lib/url_util"

export function matchesAllWords(text: string, query: string) {
    const lowerText = text.toLowerCase()
    const words = query.toLowerCase().split(" ")
    return words.every(word => lowerText.includes(word))
}

export function treePrefix(level: number) {
    return `  ${"  ".repeat(Math.max(level - 1, 0))}${level ? "┌─" : ""}· `
}

export const DEFAULT_FAVICON = browser.runtime.getURL(
    "static/defaultFavicon.svg",
)

// {{{ INTERFACES

type OptionState = "focused" | "hidden" | "normal"

export abstract class CompletionOption {
    /** What to fill into cmdline */
    value: string
    /** Control presentation of the option */
    abstract state: OptionState
}

interface CompletionSourceOptions {
    trailingSpace?: boolean
    configKey?: keyof config.default_config["completions"]
}

type PrefixFunction = (exstr: string) => null | [prefix: string , query: string]

export abstract class CompletionSource {
    options: CompletionOption[]
    node: HTMLElement
    public completion: string
    public args: string
    public trailingSpace: boolean
    protected configKey: CompletionSourceOptions["configKey"]

    get insertCompletion() {
        return !this.configKey || config.get("completions", this.configKey, "insertcompletion") !== "false"
    }
    protected prefixes: string[] = []
    protected prefixFuncs: PrefixFunction[] = []
    protected lastFocused: CompletionOption
    protected dynamicCompletionsLimit = false
    private _state: OptionState
    private _prevState: OptionState

    constructor(prefixes, options: CompletionSourceOptions = {}) {
        const commands = aliases.getCmdAliasMapping()

        // Now, for each prefix given as argument, add it to the completionsource's prefix list and also add any alias it has
        prefixes
            .map(p => !(typeof p === "function") ? p.trim() : p)
            .forEach(p => {
                if (typeof p === "function") {
                    this.prefixFuncs.push(p as PrefixFunction)
                    return
                }
                this.prefixes.push(p)
                if (commands[p])
                    this.prefixes = this.prefixes.concat(commands[p])
            })

        // Not sure this is necessary but every completion source has it
        this.prefixes = this.prefixes.map(p => p + " ")
        this.trailingSpace = options.trailingSpace ?? true
        this.configKey = options.configKey
    }

    protected canonicalisePrefix(prefix: string) {
        return aliases.expandExstr(prefix).trim()
    }

    /** Control presentation of Source */
    set state(newstate: OptionState) {
        switch (newstate) {
            case "normal":
                this.node.classList.remove("hidden")
                this.completion = undefined
                break
            case "hidden":
                this.node.classList.add("hidden")
                break
        }
        this._prevState = this._state
        this._state = newstate
    }

    get state() {
        return this._state
    }

    shouldRefresh() {
        // A completion source should be refreshed if it is not hidden or if it just became hidden
        const refresh = this._state !== "hidden" || this.state !== this._prevState
        this._prevState = this._state
        return refresh
    }

    mayMoveIframe() {
        return this._state !== "hidden" && this.dynamicCompletionsLimit
    }

    prev(inc = 1): Promise<boolean> {
        return this.next(-1 * inc)
    }

    deselect() {
        this.completion = undefined
        if (this.lastFocused !== undefined) this.lastFocused.state = "normal"
    }

    /** Update [[node]] to display completions relevant to exstr */
    public abstract filter(exstr: string): Promise<void>

    // I have made one of these for excmds, but i don't feel like going through all completions yet
    // public abstract optionsFromExstr(exstr: string): Promise<{ options: CompletionOption[], extra: object }>

    abstract next(inc?: number): Promise<boolean>
}

// Default classes

export abstract class CompletionOptionHTML extends CompletionOption {
    public html: HTMLElement
    public value

    private _state: OptionState = "hidden"

    /** Control presentation of element */
    set state(newstate: OptionState) {
        // console.log("state from to", this._state, newstate)
        switch (newstate) {
            case "focused":
                this.html.classList.add("focused")
                this.html.classList.remove("hidden")
                this.wrapCells()
                const myRect = this.html.getClientRects()[0]
                if (myRect) {
                    const container = document.getElementById("completions")
                    const boxRect = container.getClientRects()[0]
                    if (myRect.bottom > boxRect.bottom)
                        this.html.scrollIntoView()
                    else if (myRect.top < boxRect.top)
                        // Always show the top of the row, even if it doesn't all fit
                        this.html.scrollIntoView(myRect.height > boxRect.height)
                }
                break
            case "normal":
                this.html.classList.remove("focused")
                this.html.classList.remove("hidden")
                break
            case "hidden":
                this.html.classList.remove("focused")
                this.html.classList.add("hidden")
                break
        }
        this._state = newstate
    }

    get state() {
        return this._state
    }

    /** Table cells ignore max-height, so give the CSS something inside them to limit */
    private wrapCells() {
        for (const cell of this.html.querySelectorAll("td")) {
            if (!cell.hasChildNodes() || cell.querySelector(".cellContent")) continue
            const content = document.createElement("span")
            content.className = "cellContent"
            content.append(...cell.childNodes)
            // Templates put newlines before some cells' text, which .focused would display
            const first = content.firstChild
            if (first instanceof Text) first.data = first.data.replace(/^[ \t\n]*\n[ \t]*/, "")
            cell.append(content)
        }
    }
}

export interface CompletionOptionFuse extends CompletionOptionHTML {
    // For fuzzy matching
    fuseKeys: any[]
}

export interface ScoredOption {
    option: CompletionOptionFuse
    score: number
}

export abstract class CompletionSourceFuse extends CompletionSource {
    options: CompletionOptionFuse[]
    public node

    fuseOptions = {
        keys: ["fuseKeys"],
        shouldSort: true,
        includeScore: true,
        findAllMatches: true,
        ignoreLocation: true,
        ignoreFieldNorm: true,
        threshold: config.get("completionfuzziness"),
        minMatchCharLength: 1,
    }

    // PERF: Could be expensive not to cache Fuse()
    // yeah, it was.
    fuse = undefined

    protected lastExstr: string
    protected sortScoredOptions = false

    protected optionContainer = html`<table class="optionContainer"></table>`

    private fusedOptions: CompletionOptionFuse[]

    constructor(
        prefixes,
        className: string,
        title?: string | HTMLElement,
        options: CompletionSourceOptions = {},
    ) {
        super(prefixes, options)
        this.node = html`<div class="${className} hidden"></div>`
        const header =
            typeof title === "string" || title === undefined
                ? html`<div>${title || className}</div>`
                : title
        header.classList.add("sectionHeader")
        this.node.appendChild(header)
        this.node.appendChild(this.optionContainer)
        this.state = "hidden"
    }

    // Adding things here that I want to use for custom completions because it's easy
    public custom_callback(_callbackName: string) {
        // Might I want this to work on all completion sources I wonder?
        // In the end, if custom completion stuff was all finished, I think yes.
        // Currently, I think no.
        // But I can keep this noop function around for now.
        return undefined
    }

    // Helpful default implementations

    public async filter(exstr: string) {
        this.lastExstr = exstr
        await this.onInput(exstr)
        return this.updateChain()
    }

    updateChain(exstr = this.lastExstr, options = this.options) {
        if (options === undefined) {
            this.state = "hidden"
            return
        }

        const [prefix, query] = this.splitOnPrefix(exstr)

        // console.log(prefix, query, options)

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

        // Filter by query if query is not empty
        if (query) {
            this.setStateFromScore(this.scoredOptions(query))
            // Else show all options
        } else {
            options.forEach(option => (option.state = "normal"))
        }

        // Call concrete class
        this.updateDisplay()
    }

    completionForOption(option: CompletionOption) {
        const [prefix] = this.splitOnPrefix(this.lastExstr)
        return prefix ? [prefix, option.value].join(" ") : option.value
    }

    visibleCompletions() {
        if (this.state === "hidden") return []
        return (this.options || [])
            .filter(option => option.state !== "hidden")
            .map(option => this.completionForOption(option))
    }

    select(option: CompletionOption) {
        if (this.lastExstr !== undefined && option !== undefined) {
            const [prefix] = this.splitOnPrefix(this.lastExstr)
            this.completion = [prefix, option.value].join(" ")
            this.args = option.value
            option.state = "focused"
            this.lastFocused = option
        } else {
            throw new Error("lastExstr and option must be defined!")
        }
    }

    splitOnPrefix(exstr: string) {
        for (const prefix of this.prefixes) {
            if (exstr.startsWith(prefix)) {
                const query = exstr.replace(prefix, "")
                return [prefix.trim(), query]
            }
        }
        // I thought I'd want this for something, haven't used it yet though...
        for (const f of this.prefixFuncs) {
            const result = f(exstr)
            if (result)
                return result
        }
        return [undefined, undefined]
    }

    /** Rtn sorted array of {option, score} */
    scoredOptions(query: string): ScoredOption[] {
        if (this.fuse === undefined || this.fusedOptions !== this.options) {
            this.fuse = new Fuse(this.options, this.fuseOptions)
            this.fusedOptions = this.options
        }

        return this.fuse.search(query).map(result => ({
            option: result.item,
            score: result.score,
        }))
    }

    /** Set option state by score

        For now just displays all scored elements (see threshold in fuse) and
        focus the best match.
    */
    setStateFromScore(
        scoredOpts: ScoredOption[],
        autoselect = this.configKey && config.get("completions", this.configKey, "autoselect") === "true",
    ) {
        const matches = new Set(scoredOpts.map(res => res.option))

        const hidden_options = []
        for (const option of this.options) {
            if (matches.has(option)) {
                option.state = "normal"
            } else {
                option.state = "hidden"
                hidden_options.push(option)
            }
        }

        if (scoredOpts.length && autoselect) {
            this.select(scoredOpts[0].option)
        } else {
            this.deselect()
        }

        if (this.sortScoredOptions) {
            const sorted_options = scoredOpts.map(res => res.option)
            this.options = sorted_options.concat(hidden_options)
            this.fusedOptions = this.options
        }
    }

    /** Call to replace the current display */
    updateDisplay() {
        const visibleOptions = this.options.filter(o => o.state !== "hidden").map(o => o.html)
        this.optionContainer.replaceChildren(...visibleOptions)
        this.next(0)
    }

    async next(inc = 1) {
        if (this.state !== "hidden") {
            // We're abusing `async` here to help us to catch errors in backoff
            // and to make it easier to return consistent types
            /* eslint-disable-next-line @typescript-eslint/require-await */
            return backoff(async () => {
                const visopts = this.options.filter(o => o.state !== "hidden")
                const currind = visopts.findIndex(o => o.state === "focused")
                this.deselect()
                // visopts.length + 1 because we want an empty completion at the end
                const max = visopts.length + 1
                const opt = visopts[((currind + inc) % max + max) % max]
                if (opt) this.select(opt)
                return true
            })
        } else return false
    }

    // Used in getting multiple completion sources working/not completely broken
    public isHidden() {
        return this.state === "hidden"
    }

    // returns a pair of indices with -1 instead of wrapping
    // used to decide which completion source to use when going next/prev if multiple are visible
    public currentAndNextIndex(inc = 1) {
        // I had it in my head that "active" completions weren't hidden, but they are included
        if (this.state === "hidden") return [-1, -1]
        const visopts = this.options.filter(o => o.state !== "hidden")
        if (visopts.length === 0) return [-1, -1]

        const currind = visopts.findIndex(o => o.state === "focused")
        const nextind = currind + inc

        return [currind, nextind < visopts.length ? nextind : -1]
    }

    /* abstract onUpdate(query: string, prefix: string, options: CompletionOptionFuse[]) */

    // Lots of methods don't need this but some do
    // eslint-disable-next-line @typescript-eslint/no-empty-function, @typescript-eslint/no-unused-vars
    async onInput(exstr: string) {}
}

// }}}
