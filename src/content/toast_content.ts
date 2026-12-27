import * as HUD from "@src/content/hud"
import * as messaging from "@src/lib/messaging"
import { MouseRegion } from "@src/content/hud_mouse"

/*
 * Toasts are stacked above the mode indicator, which lives in the same host.
 *
 * Each toast can be used with the mouse. Mousing over the mode indicator hides everything in the host
 * until the mouse leaves the area it covered, so that you can get at the page underneath.
 * If there's no mode indicator, a small handle does the same job whenever there are toasts.
 *
TODO: make ordering toasts possible,
make individual toasts able to be mouse-hover-hidable
*/

enum ToastClass {
    base = "TridactylToast",
    text = "TridactylToastText",
    status = "TridactylToastStatus",
    log = "TridactylToastLog",
    error = "TridactylToastError",
    warn = "TridactylToastWarn",
    global = "TridactylToastGlobal",
}

let toastHost: HTMLElement = null
let toastHud: HUD.HUDElement
// Hidden by CSS if there are no toasts or the mode indicator is visible. Must be the last child of the host.
let handle: HTMLElement
let indicator: HTMLElement
let indicatorRegion: MouseRegion
const toastRegions = new Map<Element, MouseRegion>()
const toastTimers = new Map<Element, { duration: number, id?: number }>()

function createToastHost() {
    toastHost = document.createElement("div")
    toastHost.className = "TridactylToastHost"
    handle = document.createElement("div")
    handle.className = "TridactylToastHandle"
    toastHost.appendChild(handle)
    toastHud = HUD.addElement(toastHost, { name: "toasts", layer: "status" })
    toastHud.addMouseRegion(handle, { type: "hide", target: toastHost })
}

/** Put the mode indicator at the bottom of the toasts */
export function attachIndicator(elem: HTMLElement) {
    if (indicator === elem) return
    detachIndicator()
    if (!toastHost) createToastHost()
    indicator = elem
    toastHost.insertBefore(indicator, handle)
    indicatorRegion = toastHud.addMouseRegion(indicator, { type: "hide", target: toastHost })
    HUD.resize()
}

export function detachIndicator() {
    if (!indicator) return
    indicatorRegion.remove()
    indicator.remove()
    indicator = undefined
    HUD.resize()
}

function removeToast(elem: Element) {
    setToastDuration(elem, 0)
    toastRegions.get(elem)?.remove()
    toastRegions.delete(elem)
    elem.remove()
    HUD.resize()
}

/** (Re)start a toast's countdown to being removed. It doesn't run while the mouse is over the toast. */
function restartToastTimer(elem: Element) {
    const timer = toastTimers.get(elem)
    if (!timer) return
    clearTimeout(timer.id)
    if (!toastRegions.get(elem)?.hovered)
        timer.id = window.setTimeout(() => removeToast(elem), timer.duration)
}

/** @param duration in ms, 0 to display indefinitely */
function setToastDuration(elem: Element, duration: number) {
    clearTimeout(toastTimers.get(elem)?.id)
    toastTimers.delete(elem)
    if (!duration) return
    toastTimers.set(elem, { duration })
    restartToastTimer(elem)
}

const ICONS = {
    copy: "M5.5 5.5v-4h9v9h-4 M1.5 5.5h9v9h-9z",
    dismiss: "M3 3l10 10 M13 3l-10 10",
    done: "M2 8.5l4 4 8-9",
}

function setIcon(button: HTMLElement, icon: keyof typeof ICONS) {
    const svgns = "http://www.w3.org/2000/svg"
    const svg = document.createElementNS(svgns, "svg")
    svg.setAttribute("viewBox", "0 0 16 16")
    const path = document.createElementNS(svgns, "path")
    path.setAttribute("d", ICONS[icon])
    svg.appendChild(path)
    button.replaceChildren(svg)
}

function createToastButton(icon: keyof typeof ICONS, title: string, onclick: (button: HTMLElement) => void) {
    const button = document.createElement("button")
    button.className = "TridactylToastButton"
    button.title = title
    button.setAttribute("hudhintable", "true") // for :hint -hud
    // Don't take keyboard focus from the page
    button.onmousedown = ev => ev.preventDefault()
    button.onclick = () => onclick(button)
    setIcon(button, icon)
    return button
}

async function copyToastText(elem: Element, button: HTMLElement) {
    try {
        await messaging.message("excmd_background", "yank", elem.querySelector("." + ToastClass.text).textContent)
        setIcon(button, "done")
        setTimeout(() => setIcon(button, "copy"), 1000)
    } catch (e) {
        error("Couldn't copy message: " + e)
    }
}

function createToastElem(text: string, toastClasses: ToastClass[] = [], id?: string) {
    if (!toastHost) createToastHost()

    const parentEl = document.createElement("div")
    const textElem = document.createElement("span")
    parentEl.append(
        textElem,
        createToastButton("copy", "Copy message", button => copyToastText(parentEl, button)),
        createToastButton("dismiss", "Dismiss", () => removeToast(parentEl)),
    )
    textElem.className = ToastClass.text
    textElem.textContent = text

    if (id)
        parentEl.id = id

    parentEl.classList.add(ToastClass.base)
    for (const toastClass of toastClasses)
        parentEl.classList.add(toastClass)

    toastHost.insertBefore(parentEl, indicator || handle)
    toastRegions.set(parentEl, toastHud.addMouseRegion(parentEl, {
        type: "interactive",
        onHover: () => restartToastTimer(parentEl),
    }))
    HUD.resize()
    return parentEl
}

// Setting textContent on the toast itself would delete its buttons
function setToastText(elem: Element, text: string) {
    elem.querySelector("." + ToastClass.text).textContent = text
}

export function clearAll() {
    Array.from(toastRegions.keys()).forEach(removeToast)
}

export function clearByQuery(query: string) {
    Array.from(toastRegions.keys())
        .filter(elem => elem.matches(query))
        .forEach(removeToast)
}

export async function refreshGlobalStatusToasts() {
    const globals: { [id: string]: string } = await messaging.message("toast_background", "getGlobalStatusToasts")
    Array.from(toastRegions.keys())
        .filter(elem => elem.classList.contains(ToastClass.global) && !(elem.id in globals))
        .forEach(removeToast)
    Object.entries(globals)
        .forEach(([id, text]) => status(text, id, true))
}

/**
 * Display a message indefinitely. If there is an existing toast with a matching ID, replace its text.
 */
export function status(text: string, id: string, global = false) {
    const existing = toastHost?.querySelector((id ? "#" + id : "") + "." + ToastClass.status)
    if (existing) {
        setToastText(existing, text)

        if (global) {
            existing.classList.add(ToastClass.global)
        } else {
            existing.classList.remove(ToastClass.global)
        }

        return existing
    }
    return createToastElem(text, global ? [ToastClass.status, ToastClass.global] : [ToastClass.status], id)
}

export const [log, error, warn] = (() => [ToastClass.log, ToastClass.error, ToastClass.warn]
    .map(toastClass => function(text: string, duration = 3000) {
        let elem = toastHost?.querySelector("." + toastClass)
        if (elem) setToastText(elem, text)
        else elem = createToastElem(text, [toastClass])
        setToastDuration(elem, duration)
        return elem
    })
)()

import * as SELF from "@src/content/toast_content"
messaging.addListener("toast_content", messaging.attributeCaller(SELF))
