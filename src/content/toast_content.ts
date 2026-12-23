import * as HUD from "@src/content/hud"
import * as messaging from "@src/lib/messaging"

enum ToastClass {
    base = "TridactylToast",
    status = "TridactylToastStatus",
    log = "TridactylToastLog",
    error = "TridactylToastError",
    warn = "TridactylToastWarn",
    global = "TridactylToastGlobal",
}

let toastHost = null
function createToastHost() {
    const host = document.createElement("div")
    host.className = "TridactylToastHost"
    HUD.addElement(host, {
        mouseable: true,
        name: "toasts",
    })
    toastHost = host
    return host
}

function createToastElem(text: string, toastClasses: ToastClass[] = [], id?: string) {
    if (!toastHost) createToastHost()

    const elem = document.createElement("div")
    elem.textContent = text

    if (id)
        elem.id = id

    elem.classList.add(ToastClass.base)
    for (const toastClass of toastClasses)
        elem.classList.add(toastClass)

    toastHost.appendChild(elem)
    return elem
}

export function clearAll() {
    toastHost?.replaceChildren()
}

export function clearByQuery(query: string) {
    toastHost?.querySelectorAll(query).forEach(el => el.remove())
}

export async function refreshGlobalStatusToasts() {
    const globals: { [id: string]: string } = await messaging.message("toast_background", "getGlobalStatusToasts")
    clearByQuery("." + ToastClass.global)
    Object.entries(globals)
        .forEach(([id, text]) => status(text, id, true))
}

/**
 * Display a message indefinitely. If there is an existing toast with a matching ID, replace its text.
 */
export function status(text: string, id: string, global = false) {
    const existing = toastHost?.querySelector((id ? "#" + id : "") + "." + ToastClass.status)
    if (existing) {
        existing.textContent = text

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
    .map(toastClass => {
        const timeouts = new Map<HTMLElement, number>()
        return function(text: string, duration = 0) {
            let elem = toastHost?.querySelector("." + toastClass)

            if (elem) {
                elem.textContent = text
                const timeout = timeouts.get(elem)
                if (timeout) {
                    clearTimeout(timeout)
                    timeouts.delete(elem)
                }
            } else {
                elem = createToastElem(text, [toastClass])
            }

            if (duration) {
                timeouts.set(elem, setTimeout(() => {
                    elem.remove()
                    timeouts.delete(elem)
                }, duration))
            }

            return elem
        }
    })
)()

import * as SELF from "@src/content/toast_content"
messaging.addListener("toast_content", messaging.attributeCaller(SELF))
