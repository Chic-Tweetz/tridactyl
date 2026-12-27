/**
 * Mouse handling for the HUD.
 *
 * The HUD iframe covers the whole page, so it can't receive mouse events without blocking the page.
 * Instead, each MouseRegion puts an invisible "proxy" over its element, outside of the iframe.
 *
 * Mousing over a proxy "enters" its region, which does one of two things:
 * - interactive: let the iframe have mouse events, so the element can be used
 * - hide: hide a target (the element itself by default), so the page underneath can be used
 *
 * While a region is entered, four "surrounders" fill the rest of the screen.
 * Mousing over one of those leaves the region & returns everything to normal.
 *
 * Hovering only ever changes `visibility`, so it can't conflict with anything using
 * `display`/classes to hide elements. It also preserves layout, so we still know when to unhide.
 */
import * as config from "@src/lib/config"

export type MouseBehaviour =
    | { type: "interactive", onHover?: (hovered: boolean) => void }
    | { type: "hide", target?: HTMLElement }

// Which proxies are on top when they overlap. Elements themselves are ordered by CSS z-index
const LAYERS = { status: 1, popup: 2, cmdline: 3 }
const SURROUNDER_LAYER = 4
export type Layer = keyof typeof LAYERS

const regions = new Set<MouseRegion>()
let active: MouseRegion | null = null
let surrounders: HTMLElement[]

// If there's no iframe then elements receive mouse events without any help
let noiframe = false
export function setNoIframe(value: boolean) {
    noiframe = value
    updatePointerEvents()
}

let setIframeInteractive: ((interactive: boolean) => void) | undefined
export function onIframeInteractive(callback: (interactive: boolean) => void) {
    setIframeInteractive = callback
}

export const overlayHost = document.createElement("div")
overlayHost.style.cssText = "position: fixed; top: 0; left: 0; width: 0; height: 0"

function setFixedRect(element: HTMLElement, rect: DOMRect) {
    element.style.position = "fixed"
    element.style.left = rect.x + "px"
    element.style.top = rect.y + "px"
    element.style.width = rect.width + "px"
    element.style.height = rect.height + "px"
}

function debugStyle(element: HTMLElement, property: string, value: string) {
    config.getAsync("huddebug").then(debug => {
        if (debug === "true") element.style.setProperty(property, value)
    })
}

export class MouseRegion {
    readonly proxy = document.createElement("div")
    hovered = false

    constructor(
        readonly element: HTMLElement,
        readonly behaviour: MouseBehaviour,
        layer: Layer = "popup",
        name = "",
    ) {
        element.style.pointerEvents = behaviour.type === "interactive" ? "all" : "none"

        this.proxy.setAttribute("hudname", name)
        this.proxy.style.zIndex = String(LAYERS[layer])
        this.proxy.addEventListener("mouseenter", () => enter(this))
        // Without an iframe, the proxies of interactive elements don't get mouse events
        element.addEventListener("mouseenter", () => noiframe && this.setHovered(true))
        element.addEventListener("mouseleave", () => noiframe && this.setHovered(false))
        debugStyle(this.proxy, "border", "1px solid red")
        overlayHost.appendChild(this.proxy)

        regions.add(this)
        observe(element)
        this.update()
        updatePointerEvents()
    }

    get hideTarget() {
        return this.behaviour.type === "hide"
            ? this.behaviour.target || this.element
            : null
    }

    /** The area the mouse must leave to undo entering this region */
    get area() {
        const rects = [this.element, this.hideTarget]
            .filter(Boolean)
            .map(element => element.getBoundingClientRect())
            .filter(rect => rect.width && rect.height)
        if (!rects.length) return new DOMRect()

        const x = Math.min(...rects.map(rect => rect.x))
        const y = Math.min(...rects.map(rect => rect.y))
        return new DOMRect(
            x,
            y,
            Math.max(...rects.map(rect => rect.right)) - x,
            Math.max(...rects.map(rect => rect.bottom)) - y,
        )
    }

    setHovered(hovered: boolean) {
        if (this.hovered === hovered) return
        this.hovered = hovered
        if (this.behaviour.type === "interactive") this.behaviour.onHover?.(hovered)
    }

    update() {
        setFixedRect(this.proxy, this.element.getBoundingClientRect())
    }

    setEnabled(enabled: boolean) {
        if (!enabled && active === this) leave()
        this.proxy.style.display = enabled ? "" : "none"
        if (enabled) this.update()
    }

    remove() {
        if (active === this) leave()
        regions.delete(this)
        resizeObserver?.unobserve(this.element)
        this.proxy.remove()
    }
}

function enter(region: MouseRegion) {
    if (active === region) return
    leave()
    active = region

    if (region.hideTarget)
        region.hideTarget.style.setProperty("visibility", "hidden", "important")
    else
        setIframeInteractive?.(true)

    updatePointerEvents()
    updateSurrounders()
    overlayHost.append(...surrounders)
    region.setHovered(true)
}

export function leave() {
    if (!active) return
    const region = active
    active = null

    if (region.hideTarget)
        region.hideTarget.style.removeProperty("visibility")
    else
        setIframeInteractive?.(false)

    updatePointerEvents()
    surrounders.forEach(surrounder => surrounder.remove())
    region.setHovered(false)
}

function updatePointerEvents() {
    for (const region of regions) {
        const passthrough =
            region === active ||
            active?.hideTarget?.contains(region.element) ||
            (noiframe && region.behaviour.type === "interactive")
        region.proxy.style.pointerEvents = passthrough ? "none" : "all"
    }
}

function updateSurrounders() {
    if (!surrounders) {
        surrounders = Array.from({ length: 4 }, () => {
            const surrounder = document.createElement("div")
            surrounder.style.pointerEvents = "all"
            surrounder.style.zIndex = String(SURROUNDER_LAYER)
            surrounder.addEventListener("mouseover", leave)
            debugStyle(surrounder, "background", "rgba(0,0,200,0.5)")
            return surrounder
        })
    }

    const { left, top, right, bottom } = active.area
    const { innerWidth, innerHeight } = window
    ;[
        [0, 0, left, innerHeight],
        [0, 0, innerWidth, top],
        [right, 0, innerWidth - right, innerHeight],
        [0, bottom, innerWidth, innerHeight - bottom],
    ].forEach(([x, y, width, height], i) =>
        setFixedRect(
            surrounders[i],
            new DOMRect(x, y, Math.max(0, width), Math.max(0, height)),
        ),
    )
}

/** Moving one element can move others, so always update everything. There are only ever a few regions. */
export function updateRegions() {
    regions.forEach(region => region.update())
    if (active) updateSurrounders()
}

// Uninitialised because ResizeObserver makes tests fail
let resizeObserver: ResizeObserver
export function observe(element: Element) {
    if (!resizeObserver) resizeObserver = new ResizeObserver(updateRegions)
    resizeObserver.observe(element)
}
