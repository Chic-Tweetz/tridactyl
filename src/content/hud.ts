/**
 * Intention: keep all Tridactyl UI contained.
 * When possible, also keep it in an iframe so we can be happy that nothing sensitive leaks to the page.
 *
 * Because they're added to a fullscreen iframe, we can't use mouse events directly because it'd block the page.
 * See hud_mouse.ts for how that's dealt with.
 *
 * Tridactyl UI includes: cmdline, toasts (which include the mode indicator), whichkey, hint flags
 * also previously :find highlights but they now use the highlight API
 *
 * I also want to make it simple to inject any old element.
 *
 * For instance, a simple "hint to choose" display like my big old hint-to-select-tab :js script I made that one time
 *
 * That'll need its own module though. We'll just handle adding/removing UI elements here.
 */
import * as styling from "@src/content/styling"
import * as hinting from "@src/content/hinting"
import * as config from "@src/lib/config"
import * as mouse from "@src/content/hud_mouse"

/* TODO:

- might be nice to deliberately keep track of layers
and perhaps make them groupable
(mouse proxies have layers now, see hud_mouse.ts, but elements still use z-index)

i've added "salvage" functions for if document.write et al are called
i wonder if we could have another mechanism for handling a lost hud iframe
anything added by addElement would be "dead" and unusable (I THINK)
... just make sure on that please? I'm not actually sure which elements were dead

*/

const hudElements = new Map<Element, HUDElement>()

let noiframe = false
let initQueue: HUDElement[] = []
let hudIframe = null

const elementHost = document.createElement("div")
maximiseElement(elementHost)
elementHost.style.pointerEvents = "none" // Mouseable elements override this

mouse.onIframeInteractive(interactive => {
    if (hudIframe) hudIframe.style.pointerEvents = interactive ? "all" : "none"
})

const hud = document.createElement("div")

// open shadow on tridactyl pages, mainly so the cmdline iframe can be accessed in e2e testing
const shadow = hud.attachShadow({
    mode: window.location.href.startsWith(browser.runtime.getURL("")) ?
    "open" : "closed"
})
let initPromise

// Automatically call showPopover() or removeAttribute("popover") depending on whether at least 1 popover element is visible
const visiblePopovers: Set<Element> = new Set()

// const allowNoIframeWorkaround = true // config setting I suppose? Also I've added it as an option for individual elements now
const autoFail = false // for testing

type HideOptionKeyValue = [key: string, value: string, noReverse?: boolean]
type HideOptionKey = [key: string, noReverse?: boolean]
// const hintables: Set<Element> = new Set()
// on allowNoIframeFallback, consider:
// cmdline - in its own iframe anyway (so allow!)
// mode indicator - currently exposed so might as well allow, can show last used excmd so some may prefer blocking if no iframe
// hinting - doesn't expose anything sensitive, allow
// is there any other UI in tridactyl (by deafult)? don't think so
// however, I want to make a "hintable" option selector (similar to/enabling a version of that crazy :js tab picker i made)
// i also like the idea of adding input elements to the page that the page can't see, which i have felt may be uesful on some occasions
export interface UIElementOptions {
    mouseable?: boolean | "hide",
    hintable?: boolean,
    abortIfNoIframe?: boolean,
    beforeElement?: string | Element,
    afterElement?: string | Element,
    popover?: boolean,
    name?: string, // identifier, currently just added as a "hudname" attribute on the element
    unique?: boolean, // replace any existing element with the same name
    layer?: mouse.Layer,
    startHidden?: boolean,
    hidingOptions?: {
        hideClasses?: HideOptionKey[],
        showClasses?: HideOptionKey[],
        hideAttributes?: HideOptionKeyValue[],
        showAttributes?: HideOptionKeyValue[],
        hideStyles?: HideOptionKeyValue[],
        showStyles?: HideOptionKeyValue[],
    },
    afterAttachedCallback?: () => void,
}

function maximiseElement(element) {
    element.style.setProperty("position", "fixed", "important")
    element.style.setProperty("top", "0", "important")
    element.style.setProperty("left", "0", "important")
    element.style.setProperty("width", "100%", "important")
    element.style.setProperty("height", "100%", "important")
}

export function query(selector) {
    return elementHost.querySelector(selector) || elementHost.querySelector(`[hudname="${selector}"]`)
}

export function queryAll(selector) {
    return Array.from(elementHost.querySelectorAll(selector))
}

export function getAllElements() {
    return Array.from(elementHost.children)
}

export function popover(pop = true) {
    if (pop && typeof hud.showPopover === "function") {
        hud.setAttribute("popover", "manual")
        hud.showPopover()
    } else if (!pop) {
        hud.removeAttribute("popover")
    }
}

export function isConnected(elementOrSelector: Element | string) {
    if (typeof elementOrSelector === "string") {
        return query(elementOrSelector) ||
            initQueue.find(({ element }) =>
                element.matches(elementOrSelector) ||
                element.matches(`[hudname=${elementOrSelector}]`)
            )
    }

    return elementOrSelector.isConnected ||
        initQueue.find(({ element }) => elementOrSelector === element)
}

/** An element attached (or waiting to be attached) to the HUD. Returned by addElement. */
export class HUDElement {
    private visible: boolean
    private region?: mouse.MouseRegion
    private childRegions = new Set<mouse.MouseRegion>()

    constructor(readonly element: HTMLElement, readonly options: UIElementOptions) {
        this.visible = !options.startHidden
    }

    get attached() {
        return elementHost.contains(this.element)
    }

    get hidden() {
        return !this.visible
    }

    show() {
        this.visible = true
        if (!this.attached) return

        const { element, options } = this
        // Added so the commandline can be hidden exclusively by adding the "hidden" class
        // Because the arc theme's animations break otherwise
        const hideOptions = options.hidingOptions
        if (hideOptions) {
            hideOptions.hideAttributes?.forEach(([k, _v, noReverse]) => !noReverse && element.removeAttribute(k))
            hideOptions.hideClasses?.forEach(([c, noReverse]) => !noReverse && element.classList.remove(c))
            hideOptions.hideStyles?.forEach(([k, _v, noReverse]) => !noReverse && element.style.removeProperty(k))
            hideOptions.showAttributes?.forEach(([k, v]) => element.setAttribute(k, v))
            hideOptions.showClasses?.forEach(([c]) => element.classList.add(c))
            hideOptions.showStyles?.forEach(([k, v]) => element.style.setProperty(k, v, "important"))
        } else {
            if (element.style.display === "none")
                element.style.removeProperty("display")
            element.removeAttribute("hidden")
            element.classList.remove("hidden")
        }

        if (options.popover) {
            visiblePopovers.add(element)
            popover()
        }

        this.region?.setEnabled(true)
    }

    hide() {
        this.visible = false
        if (!this.attached) return

        const { element, options } = this
        const hideOptions = options.hidingOptions
        if (hideOptions) {
            hideOptions.showAttributes?.forEach(([k, _v, noReverse]) => !noReverse && element.removeAttribute(k))
            hideOptions.showClasses?.forEach(([c, noReverse]) => !noReverse && element.classList.remove(c))
            hideOptions.showStyles?.forEach(([k, _v, noReverse]) => !noReverse && element.style.removeProperty(k))
            hideOptions.hideAttributes?.forEach(([k, v]) => element.setAttribute(k, v))
            hideOptions.hideClasses?.forEach(([c]) => element.classList.add(c))
            hideOptions.hideStyles?.forEach(([k, v]) => element.style.setProperty(k, v, "important"))
        } else {
            element.style.setProperty("display", "none", "important")
            element.setAttribute("hidden", "true")
            element.classList.add("hidden")
        }

        this.region?.setEnabled(false)
        this.removePopover()
    }

    /** Remove from the HUD, or from the queue if it's still waiting to be attached */
    remove() {
        initQueue = initQueue.filter(queued => queued !== this)
        salvagedQueue = salvagedQueue.filter(queued => queued !== this)
        this.removeRegions()
        this.removePopover()
        if (hudElements.get(this.element) === this) hudElements.delete(this.element)
        this.element.remove()
    }

    /** Give part of this element its own mouse behaviour. Remove the region when that part is removed. */
    addMouseRegion(child: HTMLElement, behaviour: mouse.MouseBehaviour) {
        const region = new mouse.MouseRegion(child, behaviour, this.options.layer, this.options.name)
        this.childRegions.add(region)
        mouse.observe(this.element)
        return region
    }

    /** Used by addElement once the HUD is ready */
    attach() {
        const { element, options } = this
        if (noiframe && options.abortIfNoIframe && config.get("hudnoiframe") !== "true") return

        if (options.name && options.unique) {
            queryAll(`[hudname="${options.name}"]`)
                .filter(existing => existing !== element)
                .forEach(removeElement)
        }

        if (!hud.isConnected) document.documentElement.appendChild(hud)

        element.setAttribute("hudname", options.name || element.id || Math.random().toString())
        if (options.hintable) element.setAttribute("hudhintable", "true")
        if (options.popover) element.setAttribute("hudautopopover", "true")

        const findAdjacent = (adjacent: string | Element) =>
            typeof adjacent === "string" ? elementHost.querySelector(adjacent) : adjacent
        const before = options.beforeElement && findAdjacent(options.beforeElement)
        const after = options.afterElement && findAdjacent(options.afterElement)
        try {
            if (before) before.insertAdjacentElement("beforebegin", element)
            else if (after) after.insertAdjacentElement("afterend", element)
        } catch {}
        if (!this.attached) elementHost.appendChild(element)

        if (options.mouseable) {
            this.region = new mouse.MouseRegion(
                element,
                { type: options.mouseable === "hide" ? "hide" : "interactive" },
                options.layer,
                element.getAttribute("hudname"),
            )
            if (options.mouseable !== "hide") element.classList.add("TridactylMouseable")
        } else if (noiframe) {
            element.style.pointerEvents = "none"
        }

        if (this.visible) this.show()
        else this.hide()

        setTimeout(mouse.updateRegions)
        options.afterAttachedCallback?.()
    }

    removeRegions() {
        this.region?.remove()
        this.region = undefined
        this.childRegions.forEach(region => region.remove())
        this.childRegions.clear()
    }

    private removePopover() {
        if (visiblePopovers.delete(this.element) && visiblePopovers.size === 0)
            popover(false)
    }
}

function getHUDElement(elementOrSelector: Element | string) {
    return hudElements.get(
        typeof elementOrSelector === "string"
            ? query(elementOrSelector)
            : elementOrSelector
    )
}

// Prefer using the HUDElement returned by addElement
export function show(elementOrSelector: Element | string) {
    getHUDElement(elementOrSelector)?.show()
}

export function hide(elementOrSelector: Element | string) {
    getHUDElement(elementOrSelector)?.hide()
}

export function blur(element) {
    element.blur()
    hudIframe?.blur?.()
}

export function toggleHidden(elementOrSelector: Element | string) {
    const hudElement = getHUDElement(elementOrSelector)
    if (hudElement?.hidden) hudElement.show()
    else hudElement?.hide()
}

/** Usually automatic, but can be used if something has moved without anything being resized */
export function resize(_element?: Element) {
    mouse.updateRegions()
}

export function addElement(element: HTMLElement, options: UIElementOptions = {}) {
    // Adding an element again replaces its options
    hudElements.get(element)?.removeRegions()
    initQueue = initQueue.filter(queued => queued.element !== element)

    const hudElement = new HUDElement(element, options)
    hudElements.set(element, hudElement)

    if (!hudIframe && !noiframe) {
        initQueue.push(hudElement)
        init()
    } else {
        hudElement.attach()
    }
    return hudElement
}

export function getHudIframe() {
    return hudIframe
}

export function getHudShadowHost() {
    return hud
}

// Stop hinting proxies and stuff
export function isHUDElement(element) {
    return shadow.contains(element) || element === hud
}

export function getHintableElements(selectors = "*", filters: ((ele: HTMLElement) => boolean)[] = []) {
    // return Array.from(hintables)
    if (!elementHost) return []
    return (Array.from(elementHost.querySelectorAll(selectors)))
        .filter(
            el => (el as HTMLElement).matches("[hudhintable],[hudhintable] *") &&
            typeof (el as HTMLElement).click === "function" && // Skip parts of SVG icons
            filters.every(filter => filter(el as HTMLElement))
        )
}

export function hint() {
    hinting.hintPage(
        hinting.toHintablesArray(getHintableElements()),
        element => element.click(),
    )
}

function makeHudIframe(): Promise<HTMLIFrameElement> {
    if (config.get("hudnoiframe") === "true") {
        hudIframe = null
        noiframe = true
        mouse.setNoIframe(true)
        makeNoIframeBackupHost()
        return Promise.reject()
    }

    const iframe = document.createElement("iframe")
    iframe.setAttribute(
        "src",
        browser.runtime.getURL("static/blank.html"),
    )

    maximiseElement(iframe)
    iframe.style.pointerEvents = "none"
    iframe.style.border = "none"
    iframe.style.colorScheme = "light dark"

    return new Promise((resolve, reject) => {
        iframe.addEventListener("load", () => {
            if (iframe.contentDocument && !autoFail) {
                // const win = iframe.contentWindow
                const doc = iframe.contentDocument

                doc.documentElement.appendChild(elementHost)

                // elementHost = doc.documentElement
                styling.theme(iframe.contentDocument.documentElement)
                hudIframe = iframe
                resolve(iframe)
            } else {
                console.error("Could not access HUD iframe's content")
                iframe.remove()
                hudIframe = null
                noiframe = true
                mouse.setNoIframe(true)
                makeNoIframeBackupHost()
                reject()
            }
        })
        shadow.appendChild(iframe)
    })
}

// If iframe is detached, we'll lose anything in it (dead elements)
// if we know it's going to happen we can take everything out first
// e.g. if document.write is called we can do this first and reattachElements after

let salvagedQueue: HUDElement[] = []
let salvaged = false

export function salvageElements() {
    console.warn("HUD: salvaging elements after document.write/writeln/open call")
    if (initQueue.length) {
        salvagedQueue = salvagedQueue.concat(initQueue)
        initQueue = []
    }
    mouse.leave()
    initPromise = null
    hudIframe = null

    elementHost.remove()
    shadow.replaceChildren()
    hud.remove()
    salvaged = true
}

export function reattachElements() {
    if (initPromise) {
        return
    }

    init()
    .catch(() => {
        hudIframe = null
    })
    .finally(() => {
        console.warn("HUD: reattaching elements")
        salvagedQueue.forEach(hudElement => hudElement.attach())
        salvagedQueue = []
        salvaged = false

        // Seems reattaching a popover makes it invisible
        if (hud.hasAttribute("popover")) {
            popover(true)
        }
    })
}

// If you have no iframe and still want to allow elements to be added
// you can skip all the mouse event workarounds
// but in the meantime i guess this is fine
function makeNoIframeBackupHost() {
    const styleHolder = document.createElement("div")
    styleHolder.style.display = "none"
    styleHolder.id = "tridactyl-styles"
    shadow.prepend(styleHolder)
    styling.theme(shadow)
    // elementHost = document.createElement("div")
    // elementHost.style.position = "fixed"
    // elementHost.style.top = "0"
    // elementHost.style.left = "0"
    // elementHost.style.width = "100%"
    // elementHost.style.height = "100%"
    shadow.appendChild(elementHost)
}

function init() {
    if (initPromise) return initPromise
    attachHud()

    initPromise = makeHudIframe()

    initPromise
    .catch(() => {
        initPromise = null // Why do I do this?
        hudIframe = null
    })
    .finally(() => {
        shadow.appendChild(mouse.overlayHost)
        const queue = initQueue
        initQueue = []
        queue.forEach(hudElement => hudElement.attach())
    })

    // Let's just brute-force make sure the elements have their proxies in the right place
    // setTimeout(onresize, 50)
    // setTimeout(onresize, 500)
    // setTimeout(onresize, 1000)
    return initPromise
}

export function removeElement(element: Element) {
    const hudElement = hudElements.get(element)
    if (hudElement) hudElement.remove()
    else element.remove()
}

export function attachHud() {
    hud.className = "TridactylHud"
    document.documentElement.appendChild(hud)
    window.removeEventListener("resize", onresizeDebounced)
    window.addEventListener("resize", onresizeDebounced)
}

let lastResize = 0
let resizeTimer = null
const RESIZE_DELAY = 50
function onresizeDebounced() {
    clearTimeout(resizeTimer)
    const now = performance.now()
    if (now > lastResize + RESIZE_DELAY) {
        lastResize = now
        onresize()
    } else {
        resizeTimer = setTimeout(() => {
            lastResize = performance.now()
            onresize()
        }, RESIZE_DELAY)
    }
}

function onresize() {
    if (salvaged) return
    mouse.updateRegions()
}
