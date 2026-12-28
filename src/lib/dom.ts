import * as config from "@src/lib/config"
import state from "@src/state"
import * as State from "@src/state"
import * as Logging from "@src/lib/logging"
import { contentState } from "@src/content/state_content"
import {
    activeTabId,
    openInNewTab,
    activeTabContainerId,
    inContentScript,
} from "@src/lib/webext"
import * as HUD from "@src/content/hud"
const logger = new Logging.Logger("dom")
import { hintElemStyles } from "@src/content/styling"
import {
    shouldEnterInsertMode,
    shouldExitInsertMode,
} from "@src/content/controller_content"
import { getIframe } from "@src/content/commandline_content"
import { textEditProxy } from "@src/content/editor"
import * as _EditorCmds from "@src/lib/editor"

export function afterPageLoad(action: () => void) {
    const run = () =>
        window.requestIdleCallback?.(action, { timeout: 1000 }) ??
        setTimeout(action)
    if (document.readyState === "complete") run()
    else window.addEventListener("load", run, { once: true })
}

// From saka-key lib/dom.js, under Apachev2

/**
 * Given a DOM element, returns true if you can edit it with key presses or
 * if the element is of a type that should handle its own keypresses
 * (e.g. role=application for google docs/sheets)
 * TODO: work on case sensitivity
 * consider all the possible cases
 * @param {HTMLElement} element
 * @returns {boolean}
 */
export function isTextEditable(element: Element) {
    if (element) {
        const blacklistSelectors = config.get("inputsblacklistselectors")
        // Disabled options can remain focusable, so prefer their listbox owner.
        const keyboardWidget =
            config.get("inputsblacklistwidgets") === "false"
                ? element.closest('[role="listbox"]') ||
                element.closest(
                    '[role="combobox"], [role="option"], [aria-haspopup="listbox"], .ui.selection.dropdown[tabindex]:not(.disabled)',
                )
                : null
        if (
            (element as any).readOnly === true ||
            (element as any).ariaReadOnly === "true" ||
            (keyboardWidget || element).closest('[aria-disabled="true"]') ||
            (blacklistSelectors && (keyboardWidget || element).matches(blacklistSelectors))
        )
            return false
        // HTML is always upper case, but XHTML is not necessarily upper case
        if (element.nodeName.toUpperCase() === "INPUT") {
            return isEditableHTMLInput(element as HTMLInputElement)
        }

        if (
            ["SELECT", "TEXTAREA", "OBJECT"].includes(
                element.nodeName.toUpperCase(),
            )
        ) {
            return true
        }

        // Keyboard widgets own their input; Semantic UI does not expose a role.
        if (keyboardWidget) {
            return true
        }

        // These properties are only defined on HTMLElements
        const win = element.ownerDocument?.defaultView
        if (win && element instanceof win.HTMLElement) {
            if (element.contentEditable === undefined) {
                // This happens on e.g. svgs.
                return false
            }
            if (element.isContentEditable) {
                return true
            }
        }

        // ARIA stuff isn't pulled out into fields, so we have to
        // manually inspect the attributes to find it.
        // Google products perform some witchcraft with its search input as
        // seen in #1031, the conditional seems to be enough to fix it.
        if (element.hasOwnProperty("attributes")) {
            for (const attr of element.attributes) {
                if (attr.name === "role" && attr.value === "application") {
                    return true
                }
            }
        }
    }
    return false
}

/*
 * Returns a proxy wrapping text commands for a given input element.
 */
export function wrapTextInput(input: HTMLElement) {
    if (isTextEditable(input))
        return textEditProxy(input)

    logger.error("Element is not text editable", input)
    return null
}

/**
 * Returns whether the passed HTML input element is editable
 * @param {HTMLInputElement} element
 */
function isEditableHTMLInput(element: HTMLInputElement) {
    if (element.disabled || element.readOnly) return false
    switch (element.type) {
        case undefined:
        case "text":
        case "search":
        case "email":
        case "url":
        case "number":
        case "password":
        case "date":
        case "tel":
            return true
    }
    return false
}

export function isWithinDisabledFormControl(element: Element): boolean {
    return element.closest(":disabled:not(fieldset)") !== null
}

/**
 * Dispatch a mouse event to the target element
 * based on cVim's implementation
 * @param {HTMLElement} element
 * @param {'hover' | 'unhover' | 'click'} type
 * @param {{ ctrlKey, shiftKey, altKey, metaKey }} modifierKeys
 */
export function mouseEvent(
    element: Element,
    type: "hover" | "unhover" | "click",
    modifierKeys = {},
) {
    let events = []
    switch (type) {
        case "unhover":
            events = ["mousemove", "mouseout", "mouseleave"]
            break
        case "click":
            events = ["mousedown", "mouseup", "click"]
        case "hover":
            events = ["mouseover", "mouseenter", "mousemove"].concat(events)
            break
    }
    events.forEach(type => {
        const event = new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            detail: 1, // usually the click count
            ...modifierKeys,
        })
        element.dispatchEvent(event)
    })
}

/** Exclude whitespace and wrappers with one substantial text-bearing child. */
function hasDistinctText(element: Element, includeInvisibleChildren: boolean) {
    let childWithText: Element | undefined
    for (const node of element.childNodes) {
        if (
            (node.nodeType === Node.TEXT_NODE ||
                node.nodeType === Node.CDATA_SECTION_NODE) &&
            (node as CharacterData).data.trim() !== ""
        ) {
            return true
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.textContent.trim() === "") continue
        if (childWithText) return true
        childWithText = node as Element
    }
    return (
        childWithText !== undefined &&
        !includeInvisibleChildren &&
        !isSubstantial(childWithText)
    )
}

export function elementsWithText(includeInvisible = false) {
    return getElemsBySelector("*", [
        isVisibleFilter(includeInvisible),
        hint => hasDistinctText(hint, includeInvisible),
    ])
}

/** Iterable of elements that match xpath.

    Adapted from stackoverflow
 */
export function* elementsByXPath(xpath, parent?) {
    const query = document.evaluate(
        xpath,
        parent || document,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null,
    )
    for (let i = 0, length = query.snapshotLength; i < length; ++i) {
        yield query.snapshotItem(i)
    }
}

/** Type for functions that can filter element arrays */
type ElementFilter = (element: Element) => boolean

/** getComputedStyle is supposed to be slow, so I'm trying a cache out */
const computedStyleCache = (() => {
    let computed_style_cache: WeakMap<Element, CSSStyleDeclaration> = new WeakMap()
    window.addEventListener("blur", () => computed_style_cache = new WeakMap())
    // let clearQueued = false

    return function(elem: Element) {
        let style = computed_style_cache.get(elem)
        if (!style) {
            style = getComputedStyle(elem)
            computed_style_cache.set(elem, style)
        }

        // if (!clearQueued) {
        //     clearQueued = true
        //     setTimeout(() => {
        //         computed_style_cache = new WeakMap()
        //         clearQueued = false
        //     }, 0)
        // }

        return style
    }
})()

// Opacity is really annoying :) computed styles won't reflect inherited opacity
const opacityCache = (() => {
    let opacityCache: WeakMap<Element, { value: boolean }> = new WeakMap()
    let clearQueued = false

    return function(elem: Element) {
        // Short-lived cache, intended for looping over hintables basically
        if (!clearQueued) {
            clearQueued = true
            setTimeout(() => {
                opacityCache = new WeakMap()
                clearQueued = false
            }, 0)
        }

        // Wrapped in an object to set for every element in the ancestor stack at once
        const elemStackOpacity = { value: true }
        let computedStyle

        while (elem) {
            const cached = opacityCache.get(elem)

            // Cache hit, return early (best outcome!)
            if (cached) {
                elemStackOpacity.value = cached.value
                return cached.value
            }

            opacityCache.set(elem, elemStackOpacity)
            computedStyle = computedStyleCache(elem)

            // This element and all its children are invisible
            if (computedStyle.opacity === "0") {
                elemStackOpacity.value = false
                return false
            }

            elem = elem.parentElement
        }
        // Element and all ancestors have opacity > 0
        return true
    }
})()


/** Is the element of "substantial" size and shown on the page. The element
 * doesn't need to be in the viewport. This is useful when you want to
 * scroll to something, but still want to exclude tiny and useless items
 */
export function isSubstantial(element: Element) {
    const clientRect = element.getClientRects()[0]
    if (!clientRect) return false
    const computedStyle = computedStyleCache(element)
    // remove elements that are barely within the viewport, tiny, or invisible
    switch (true) {
        case clientRect.width < 3:
        case clientRect.height < 3:
        case computedStyle.visibility !== "visible":
        case computedStyle.display === "none":
            return false
    }
    return true
}

/** This function decides whether the height attribute contained in a
   ComputedStyle matters.  For example, the height attribute doesn't matter for
   elements that have "display: inline" because their height is overriden by
   the height of the node they are in. */
export function heightMatters(style: CSSStyleDeclaration) {
    switch (style.display) {
        case "inline":
        case "table-column":
        case "table-column-group":
            /* These two depend on other factors such as the element's type (span,
         div...) or its parent's style. If the previous cases aren't enough to
         decide whether the width attribute of the element matters, we should
         maybe try to test for them.
      case "initial":
      case "inherit":*/
            return false
    }
    return true
}

/* See [[heightMatters]] */
export function widthMatters(style: CSSStyleDeclaration) {
    switch (style.display) {
        case "inline":
        case "table-column":
        case "table-column-group":
        case "table-header-group":
        case "table-footer-group":
        case "table-row-group":
        case "table-cell":
        case "table-row":
            /* Take a look at [[heightMatters]] in order to understand why these two
         cases are commented
      case "initial":
      case "inherit?:*/
            return false
    }
    return true
}

export function isVisibleFilter(
    includeInvisible: boolean,
): (_: Element | Range) => boolean {
    return (elem: Element | Range) => includeInvisible || isVisible(elem)
}

// Saka-key caches getComputedStyle. Maybe it's a good idea!
/* let cgetComputedStyle = cacheDecorator(getComputedStyle) */

/** is the element within a rect and not obscured by another element?

    From: https://github.com/lusakasa/saka-key/blob/9f560b3a718a9efda809dcb794de14b4e675b35a/src/modes/hints/client/findHints.js#L97
    Based on https://github.com/guyht/vimari/blob/master/vimari.safariextension/linkHints.js

 */
export function isVisible(thing: Element | Range) {
    if (thing instanceof Element) {
        while (typeof thing.getBoundingClientRect !== "function") {
            thing = thing.parentElement
        }
    }

    if (thing.getClientRects().length === 0) return false
    const clientRect = thing.getBoundingClientRect()

    switch (true) {
        case !clientRect:
        case clientRect.bottom < 4:
        case clientRect.top >= innerHeight - 4:
        case clientRect.right < 4:
        case clientRect.left >= innerWidth - 4:
            return false
    }

    if ("startContainer" in thing) return true

    const element = thing
    // remove elements that are barely within the viewport, tiny, or invisible
    // Only call getComputedStyle when necessary
    const computedStyle = computedStyleCache(element)
    // I'm sure the widthMatters and heightMatters are important but I don't understand them
    switch (true) {
        case clientRect.width < 3:
        case clientRect.height < 3:
        /* case widthMatters(computedStyle) && clientRect.width < 3:
        case heightMatters(computedStyle) && clientRect.height < 3: */
        case computedStyle.visibility !== "visible":
        case computedStyle.display === "none":
            return false
    }

    return true

    /* // Eliminate elements hidden by another overlapping element. */
    /* // To do that, get topmost element at some offset from upper-left corner of clientRect */
    /* // and check whether it is the element itself or one of its descendants. */
    /* // The offset is needed to account for coordinates truncation and elements with rounded borders. */
    /* // */
    /* // Coordinates truncation occcurs when using zoom. In that case, clientRect coords should be float, */
    /* // but we get integers instead. That makes so that elementFromPoint(clientRect.left, clientRect.top) */
    /* // sometimes returns an element different from the one clientRect was obtained from. */
    /* // So we introduce an offset to make sure elementFromPoint hits the right element. */
    /* // */
    /* // For elements with a rounded topleft border, the upper left corner lies outside the element. */
    /* // Then, we need an offset to get to the point nearest to the upper left corner, but within border. */
    /* const coordTruncationOffset = 2 // A value of 1 has been observed not to be enough, */
    /* // so we heuristically choose 2, which seems to work well. */
    /* // We know a value of 2 is still safe (lies within the element) because, */
    /* // from the code above, widht & height are >= 3. */
    /* const radius = parseFloat(computedStyle.borderTopLeftRadius) */
    /* const roundedBorderOffset = Math.ceil(radius * (1 - Math.sin(Math.PI / 4))) */
    /* const offset = Math.max(coordTruncationOffset, roundedBorderOffset) */
    /* if (offset >= clientRect.width || offset >= clientRect.height) { */
    /*     return false */
    /* } */
    /* let el: Node = document.elementFromPoint( */
    /*     clientRect.left + offset, */
    /*     clientRect.top + offset */
    /* ) */
    /* while (el && el !== element) { */
    /*     el = el.parentNode */
    /* } */
    /* if (!el) { */
    /*     return false */
    /* } */
    /* return true */
}

/** More accurate element visibility checking than isVisible.
 */
export async function getVisibleElemsBySelector(selector: string | null = "*", filters: ElementFilter[] = [], elements: Element[] = [], options? :{ hideObscured?: boolean }): Promise<HTMLElement[]> {
    const hideObscured = options.hideObscured !== undefined
        ? options.hideObscured
        : config.get("hinthideobscured") === "true"
    // Get frames with an accessible ItersectionObserver constructor (including top window)
    const frameWins = [window as any].concat(
        ...getAllDocumentFrames()
            .filter(frame => {
                try {
                    return (
                        (frame.contentWindow as Window & typeof globalThis).IntersectionObserver &&
                        isVisible(frame)
                    )
                } catch (e) {
                    return false
                }
            })
            .map(frame => frame.contentWindow),
    )

    // Not needed after all?
    // const { contentWins2Rects } = getFrameRects()

    // Create IntersectionObservers in all frames
    return Promise.all(
        frameWins.map(async win => {
            // const elems = selector
            //     ? Array.from(
            //         win.document.querySelectorAll(selector),
            //     ).concat(...getShadowElementsBySelector(selector, win.document))
            //     : elements.filter(elem => elem.ownerDocument === win.document)

            // Any reason to only allow either a selector or an elements array?
            // We could merge them instead:
            const elems = (selector
                    ? Array.from(
                        win.document.querySelectorAll(selector),
                    ).concat(...getShadowElementsBySelector(selector, win.document))
                    : []
                ).concat(elements.filter(elem => elem.ownerDocument === win.document))

            if (elems.length === 0) {
                return []
            }

            // not needed after all pt2
            // const crop = contentWins2Rects.get(win)

            // Entries won't be available immediately, wait for a promise
            return new Promise(resolve => {
                const visible: HTMLElement[] = []
                let observer
                let started = false
                try {
                    observer = new win.IntersectionObserver(
                        entries => {
                            started = true
                            for (const entry of entries) {
                                if (
                                    entry.isIntersecting &&
                                    entry.boundingClientRect.width > 3 &&
                                    entry.boundingClientRect.height > 3

                                    // not needed after all pt3
                                    // && !crop || (crop &&
                                    //     entry.boundingClientRect.bottom > crop.top &&
                                    //     entry.boundingClientRect.top < crop.bottom &&
                                    //     entry.boundingClientRect.right > crop.left &&
                                    //     entry.boundingClientRect.left < crop.right
                                    // )
                                ) {
                                    visible.push(entry.target)
                                }
                            }
                            observer.disconnect()

                            resolve(visible)
                        },
                        { threshold: 0.01 },
                    )
                    elems.forEach(elem => observer.observe(elem))
                } catch (e) {
                    resolve([])
                }

                // Just in case the IntersectionObserver fails somehow (can this happen?)
                setTimeout(() => {
                    if (!started) {
                        logger.error("IntersectionObserver failed to observe")
                        try {
                            observer.disconnect()
                        } catch {
                            // A removed frame can leave a dead observer.
                        }
                        resolve([])
                    }
                }, 500)
            })
        }),
    ).then(intersectingElems =>
        intersectingElems
            .flat()
            .filter(el => isNodeAlive(el as Node) && isPainted(el as HTMLElement) &&
                !HUD.isHUDElement(el) &&
                (!hideObscured || isUnobscured(el as Element)) &&
                !(
                    // Sick of hinting the whichkey iframe!
                    (el as Element).tagName === "IFRAME" &&
                    (el as HTMLIFrameElement).src === browser.runtime.getURL("static/blank.html")
                ) &&
                filters.every(filter => filter(el as HTMLElement))
            ) as HTMLElement[]
    )
}

export function isUnobscured(element: Element) {
    const win = element.ownerDocument.defaultView
    if (!win) return true
    const targetAtPoint = (x: number, y: number) => {
        let target = element
        while (true) {
            const root = target.getRootNode() as Document | ShadowRoot
            const hit = root.elementFromPoint(x, y)
            const svgAncestor = hit instanceof win.SVGElement && hit.contains(target)
            if (!target.contains(hit) && !svgAncestor) return false
            if (root === element.ownerDocument) return true
            target = (root as ShadowRoot).host
        }
    }
    const samplePoints = [0.5, 0.25, 0.75]
    return Array.from(element.getClientRects()).some(rect => {
        const left = Math.max(0, rect.left)
        const right = Math.min(win.innerWidth, rect.right)
        const top = Math.max(0, rect.top)
        const bottom = Math.min(win.innerHeight, rect.bottom)
        const width = right - left
        const height = bottom - top
        if (width <= 0 || height <= 0) return false
        return samplePoints.some(x =>
            samplePoints.some(y => targetAtPoint(left + width * x, top + height * y)),
        )
    })
}

// Like isVisible with no rect checks
// Useful to catch "visibility: hidden;" css rule which eludes the IntersectionObserver
export function isPainted(elem: HTMLElement) {
    const s = computedStyleCache(elem)
    return (
        s.visibility !== "hidden" && s.display !== "none" && opacityCache(elem)
    )
}

export const frameParents: Map<HTMLFrameElement, HTMLFrameElement> = new Map()
/** Return all frames that belong to the document (frames that belong to
 * extensions are ignored).
 *
 * @param doc   The document the frames should be fetched from
 */
export function getAllDocumentFrames(doc = document, includeHud = false, parentFrame?: HTMLFrameElement) {
    const win = doc?.defaultView as any
    if (!win || !(doc instanceof win.HTMLDocument)) return []
    const frames = (
        Array.from(doc.getElementsByTagName("iframe")) as HTMLIFrameElement[] &
            HTMLFrameElement[]
    )
        .concat(Array.from(doc.getElementsByTagName("frame")))
        .filter(frame => !frame.src.startsWith("moz-extension://"))
    if (includeHud) frames.push(HUD.getHudIframe())
        if (parentFrame)
            frames.forEach(f => frameParents.set(f, parentFrame))

        return frames.concat(
            frames.reduce((acc, f) => {
            // Errors could be thrown because of CSP
            let newFrames = []
            try {
                const doc = f.contentDocument || f.contentWindow.document
                newFrames = getAllDocumentFrames(doc, false, f)
            } catch (e) {}
            return acc.concat(newFrames)
        }, []),
    )
}

/** Return the first non-collapsed selection in this document or an accessible frame. */
export function getSelection(doc = document) {
    const selection = doc.getSelection()
    if (selection && !selection.isCollapsed) return selection
    for (const frame of getAllDocumentFrames(doc)) {
        try {
            const frameSelection = frame.contentDocument?.getSelection()
            if (frameSelection && !frameSelection.isCollapsed) return frameSelection
        } catch {}
    }
    return selection
}

/** Computes the unique CSS selector of a specific HTMLElement */
export function getSelector(e: HTMLElement) {
    function uniqueSelector(e: HTMLElement) {
        // Only matching alphanumeric selectors because others chars might have special meaning in CSS
        if (e.id && /^[a-zA-Z0-9]+$/.exec(e.id)) return `[id="${e.id}"]`
        // If we reached the top of the document
        if (!e.parentElement) return "HTML"
        // Compute the position of the element
        const index =
            Array.from(e.parentElement.children)
                .filter(child => child.tagName === e.tagName)
                .indexOf(e) + 1
        return (
            uniqueSelector(e.parentElement) +
            ` > ${e.tagName}:nth-of-type(${index})`
        )
    }
    return uniqueSelector(e)
}

let lastHintElemStyles = ""
const shadowStyleSheet = new CSSStyleSheet()

// Can't seem to access adoptedStyleSheets from extension context
// and doubly annoyingly it can be blocked in the page
// AND window.eval itself can be blocked, yeah this is just annoying all over
const addStyleSheetToShadow = (() => {
    const backup = shadowRoot => {
        if (!shadowRoot.querySelector(".TridactylShadowStyles")) {
            const style = document.createElement("style")
            style.textContent = hintElemStyles()
            style.className = "TridactylShadowStyles"
            shadowRoot.prepend(style)
        }
    }
    let allowed
    try {
        allowed = (shadow, styleSheet) => {
            try {
                return shadow.adoptedStyleSheets.push(styleSheet)
            } catch {
                return window.eval(`((shadow, styleSheet) => {
                    if (shadow.adoptedStyleSheets.indexOf(styleSheet) === -1) {
                        shadow.adoptedStyleSheets.push(styleSheet);
                    }
                })`)(shadow, styleSheet)
            }
        }
    } catch (e) {
        // window.eval blocked due to CSP
        return backup
    }

    return (shadowRoot) => {
        try {
            allowed(shadowRoot, shadowStyleSheet)
        } catch (_) {
            backup(shadowRoot)
        }
    }
})()

export function checkCss() {
    return [lastHintElemStyles, shadowStyleSheet]
}

export function getAllShadowRoots(filters: ElementFilter[] = []) {
    let root: (Document | ShadowRoot) = document
    const shadows: ShadowRoot[] = []
    let checked = 0
    do {
        root.querySelectorAll("*").forEach(elem => {
            if ((elem as any).openOrClosedShadowRoot && filters.every(filter => filter(elem))) {
                // Skip restricted shadows - can happen in extension pages eg :reader
                try {
                    // This is forbidden if the shadow is restricted
                    if (typeof (elem as any).openOrClosedShadowRoot.querySelectorAll === "function")
                        shadows.push((elem as any).openOrClosedShadowRoot)
                } catch (e) {}
            }
        })
        root = shadows[checked]
        ++checked
    } while (checked <= shadows.length)
    return shadows
}

// like getElemsBySelector but specifically for getting hint elements
// Adds styles to shadow DOMs if needed
export function getElemsAndStyleShadowHints(selector: string, filters: ElementFilter[]) {
    const elems = Array.from(document.querySelectorAll(selector))
    const shadowCss = hintElemStyles()
    if (lastHintElemStyles !== shadowCss) {
        (shadowStyleSheet as any).replace(shadowCss)
        lastHintElemStyles = shadowCss
    }
    // Filter out shadow roots using the same filters as elements (maybe, IDK)
    getAllShadowRoots(filters).forEach(shadowRoot => {
        const shadowElems = shadowRoot.querySelectorAll(selector)
        // This makes more sense: only add hint styles if there are hints to style
        if (shadowElems.length) {
            elems.push(...shadowElems)
            addStyleSheetToShadow(shadowRoot)
        }
    })
    return elems.filter(elem => filters.every(filter => filter(elem)))
}

/* Get all the elements that match the given selector inside shadow DOM */
function getShadowElementsBySelector(selector: string, within: Document | ShadowRoot | HTMLElement = document) {
    const shadowCss = hintElemStyles()
    const roots: (Document | ShadowRoot | HTMLElement)[] = [within]
    if (lastHintElemStyles !== shadowCss) {
        (shadowStyleSheet as any).replace(shadowCss)
        lastHintElemStyles = shadowCss
    }

    let elems = []
    while (roots.length) {
        const root = roots.pop() as ShadowRoot
        root.querySelectorAll("*").forEach(elem => {
            if ((elem as HTMLElement).openOrClosedShadowRoot) {
                roots.push((elem as HTMLElement).openOrClosedShadowRoot)
                try {
                    elems = elems.concat(
                        ...roots[roots.length - 1].querySelectorAll(selector),
                    )
                } catch {}
            }
        })
    }
    return elems
}

/** Get all elements that match the given selector
 *
 * @param selector   `the CSS selector to choose elements with
 * @param filters     filter to use (in thre given order) to further chose
 *                    items, or [] for all
 */
export function getElemsBySelector(selector: string, filters: ElementFilter[]) {
    let elems = HUD.getHintableElements().concat(Array.from(document.querySelectorAll(selector)))
    elems = elems.concat(...getShadowElementsBySelector(selector))
    const frameElems = getAllDocumentFrames().reduce((acc, frame) => {
        let newElems = []
        // Errors could be thrown by CSP
        try {
            const doc = frame.contentDocument || frame.contentWindow.document
            newElems = Array.from(doc.querySelectorAll(selector))
        } catch (e) {}
        return acc.concat(newElems)
    }, [])

    elems = elems.concat(frameElems)

    for (const filter of filters) {
        elems = elems.filter(filter)
    }

    return elems.filter(elem => !HUD.isHUDElement(elem))
}

/** Get the nth input element on a page
 *
 * @param nth         the element index, can be negative to start at the end
 * @param filters     filter to use (in thre given order) to further chose
 *                    items, or [] for all
 */
export function getNthElement(
    selectors: string,
    nth: number,
    filters: ElementFilter[],
): HTMLElement {
    const inputs = getElemsBySelector(selectors, filters)

    if (inputs.length) {
        const index = Number(nth)
            .clamp(-inputs.length, inputs.length - 1)
            .mod(inputs.length)

        return inputs[index] as HTMLElement
    }

    return null
}

/** Comparison function by offsetWidth/Height, used for sorting elements by their
 *  area on the page
 */
export function compareElementArea(a: HTMLElement, b: HTMLElement): number {
    const aArea = a.offsetWidth * a.offsetHeight
    const bArea = b.offsetWidth * b.offsetHeight

    return aArea - bArea
}

/** Return false if Firefox no longer permits access to a node. */
export function isNodeAlive(node: Node): boolean {
    try {
        return !!node?.nodeType
    } catch {
        return false
    }
}

export const hintworthy_js_elems: Set<Element> = new Set()
const MAX_HINTWORTHY_JS_ELEMS = 1000
const HINTWORTHY_JS_ELEMS_PRUNE_INTERVAL = 100
let hintworthy_js_elems_additions = 0

export function pruneHintworthyJSElems() {
    for (const elem of hintworthy_js_elems) {
        if (!isNodeAlive(elem) || !elem.isConnected) {
            hintworthy_js_elems.delete(elem)
        }
    }
    while (hintworthy_js_elems.size > MAX_HINTWORTHY_JS_ELEMS) {
        hintworthy_js_elems.delete(hintworthy_js_elems.values().next().value)
    }
    hintworthy_js_elems_additions = 0
}

/** Adds or removes an element from the hintworthy_js_elems array of the
 *  current tab.
 *
 *  @param {EventTarget} elem  The element add/removeEventListener is called on
 *  @param {boolean} add       true when called from addEventListener,
 *                             false from removeEventListener
 *  @param {string} event      The event name given to add/removeEventListener
 *
 *  This function must be security reviewed when Custom Elements land in Firefox
 *  https://bugzilla.mozilla.org/show_bug.cgi?id=1406825
 *
 *  This function is exported to the web content window but should only be
 *  callable from our modified add/removeEventListener because we remove the
 *  reference to it before web content runs (if added afterwards a
 *  mutationobserver on the window object would probably capture a reference to
 *  this function).
 *
 *  Just in case web content does get a direct reference or the built-in
 *  add/removeEventListener code doesn't validate elem correctly, this function
 *  must assume that its inputs are potentially malicious.
 */
export function registerEvListenerAction(
    elem: EventTarget,
    add: boolean,
    event: string,
) {
    // We're only interested in the subset of EventTargets that are Elements.
    if (!(elem instanceof window.Element)) {
        return
    }

    // Prevent bad elements from being processed
    //
    // This is defence in depth: we should never receive an invalid elem here
    // because add/removeEventListener currently throws a TypeError if the given
    // element is not a standard library EventTarget subclass.
    try {
        // Node prototype functions work on the C++ representation of the
        // Node, which a faked JS object won't have.
        // hasChildNodes() is chosen because it should be cheap.
        Node.prototype.hasChildNodes.apply(elem)
    } catch (e) {
        // Don't throw a real exception because addEventListener wouldn't and we
        // don't want to break content code.
        logger.error("Elem is not a real Node", elem)
        return
    }

    switch (event) {
        case "pointerdown":
        case "click":
        case "mousedown":
        case "mouseup":
        case "mouseover":
            if (add) {
                hintworthy_js_elems.add(elem)
                hintworthy_js_elems_additions += 1
                if (
                    hintworthy_js_elems_additions >=
                        HINTWORTHY_JS_ELEMS_PRUNE_INTERVAL ||
                    hintworthy_js_elems.size > MAX_HINTWORTHY_JS_ELEMS
                ) {
                    pruneHintworthyJSElems()
                }
            } else {
                // Possible bug: If a page adds an event listener for "click" and
                // "mousedown" and removes "mousedown" twice, we lose track of the
                // elem even though it still has a "click" listener.
                // Fixing this might not be worth the added complexity.
                hintworthy_js_elems.delete(elem)
            }
    }
}

const hijackedFunctions = new WeakMap<object, Set<string>>()
/**
 * Wrap page function calls with one or two privileged Tridactyl functions.
 *
 * If the before function returns false, the original page function (nor the after function if provided) will not run.
 *
 * Each prototype function is only wrapped once: later calls for the same function do nothing. Otherwise our wrappers
 * would stack up and run several times per call, as prototypes survive document.open.
 */
export function hijackPagePrototypeFunction(
    win = window,
    objectName: string,
    funcName: string,
    beforeOriginalFunc: null | ((that: any, ...args: any[]) => boolean),
    afterOriginalFunc?: (that: any, ...args: any[]) => void,
) {
    if (!inContentScript()) {
        return
    }

    const unsafeWindow = (win as any).wrappedJSObject
    const prototype = unsafeWindow[objectName].prototype
    const hijackedNames = hijackedFunctions.get(prototype) ?? new Set<string>()
    if (hijackedNames.has(funcName)) return
    const original = prototype[funcName]

    // Errors in our functions mustn't stop the page's own call from running or returning
    const runBefore = (that: any, ...args: any[]): boolean => {
        try {
            return beforeOriginalFunc(that, ...args)
        } catch (e) {
            logger.error(`Error before hijacked ${objectName}.${funcName}:`, e)
            return true
        }
    }
    const runAfter = (that: any, ...args: any[]): void => {
        try {
            afterOriginalFunc(that, ...args)
        } catch (e) {
            logger.error(`Error after hijacked ${objectName}.${funcName}:`, e)
        }
    }

    // Wrap the original function along with either/both of the provided functions
    if (beforeOriginalFunc && afterOriginalFunc) {
        unsafeWindow[objectName].prototype[funcName] = globalThis.cloneInto(function(
            this: ThisParameterType<typeof original>,
            ...args: Parameters<typeof original>
        ) {
            if (!runBefore(this, ...args))
                return
            const result = Reflect.apply(original, this, args)
            runAfter(this, ...args)
            return result
        }, unsafeWindow, { cloneFunctions: true })
    } else if (beforeOriginalFunc) {
        unsafeWindow[objectName].prototype[funcName] = globalThis.cloneInto(function(
            this: ThisParameterType<typeof original>,
            ...args: Parameters<typeof original>
        ) {
            if (!runBefore(this, ...args)) return
            return Reflect.apply(original, this, args)
        }, unsafeWindow, { cloneFunctions: true })
    } else if (afterOriginalFunc) {
        unsafeWindow[objectName].prototype[funcName] = globalThis.cloneInto(function(
            this: ThisParameterType<typeof original>,
            ...args: Parameters<typeof original>
        ) {
            const result = Reflect.apply(original, this, args)
            runAfter(this, ...args)
            return result
        }, unsafeWindow, { cloneFunctions: true })
    } else {
        return
    }

    hijackedNames.add(funcName)
    hijackedFunctions.set(prototype, hijackedNames)
}

export function hijackPageListenerFunctions(): void {
    ["add", "remove"].forEach(funcPrefix => hijackPagePrototypeFunction(
        window,
        "EventTarget",
        funcPrefix + "EventListener",
        null,
        (that, ...args) => {
            try {
                registerEvListenerAction(that, funcPrefix === "add", args[0])
            } catch {}
        },
    ))
}

const hijackedAttachShadows = new WeakSet()
export function hijackPageAttachShadow(
    onShadowRoot: (root: ShadowRoot) => void,
    win = window,
): void {
    if (!inContentScript()) return
    try {
        const prototype = (win as any).wrappedJSObject.Element.prototype
        const attachShadow = prototype.attachShadow
        // try {
        //     // Not quite sure what this is doing so I'm not confident in replacing it with a non-window.eval
        //     attachShadow = win.eval("p => p.attachShadow")(prototype)
        // } catch {
        //     attachShadow = (win as any).wrappedJSObject.Element.prototype.attachShadow
        // }

        if (typeof attachShadow !== "function" || hijackedAttachShadows.has(prototype)) return

        const observeShadowRoot = (host: HTMLElement) => {
            try {
                // Xray input plus a native brand check rejects fake Elements.
                Element.prototype.hasAttributes.apply(host)
                const root = host.openOrClosedShadowRoot
                if (root) onShadowRoot(root)
            } catch {}
        }

        hijackPagePrototypeFunction(
            win,
            "Element",
            "attachShadow",
            null,
            that => {
                try {
                    observeShadowRoot(that)
                } catch {}
            },
        )

        hijackedAttachShadows.add(prototype)
    } catch (e) {
        logger.warning("Could not hijack attachShadow:", e)
    }
}

/** Focuses an input element and makes sure the cursor is put at the end of the input */
export function focus(e: HTMLElement): void {
    e.focus()
    // https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/setSelectionRange
    // "Note that accordingly to the WHATWG forms spec selectionStart,
    // selectionEnd properties and setSelectionRange method apply only to
    // inputs of types text, search, URL, tel and password"
    // So you can't put the cursor at the end of an email field. I can't
    // believe how stupid this is.
    if (
        e instanceof HTMLInputElement &&
        ["text", "search", "url", "tel", "password"].includes(
            e.type.toLowerCase(),
        )
    ) {
        let pos = 0
        if (config.get("cursorpos") === "end") pos = e.value.length
        e.setSelectionRange(pos, pos)
    }
}

/** DOM reference to the last used Input field
 */
let LAST_USED_INPUT: HTMLElement = null

export function getLastUsedInput(): HTMLElement {
    return LAST_USED_INPUT
}

/** WARNING: This function can potentially recieve malicious input! For the
 *  whole discussion about this, see
 *  https://github.com/tridactyl/tridactyl/pull/225
 *
 *  Remember to check whether WebComponents change anything security-wise:
 *  https://developer.mozilla.org/en-US/docs/Web/Web_Components/Custom_Elements
 *  https://bugzilla.mozilla.org/show_bug.cgi?id=1406825
 * */
function onPageFocus(elem: HTMLElement): boolean {
    if (getIframe() && elementHasFocus(getIframe()))
        return false

    try {
        elem = elem.openOrClosedShadowRoot
            ? elem.openOrClosedShadowRoot.activeElement as HTMLElement
            : elem
    } catch {}
    if (isTextEditable(elem) && isSubstantial(elem)) {
        LAST_USED_INPUT = elem
    }
    const setting =
        config.get("modesubconfigs", contentState.mode, "allowautofocus") ||
        config.get("allowautofocus")
    return setting === "true"
}

async function setInput(el) {
    state.lastInputSelector = getSelector(el)
    const tab = await activeTabId()
    // store maximum of 10 elements to stop this getting bonkers huge
    const arr = (await State.getAsync("prevInputs")).concat({
        tab,
        inputId: el.id,
    })
    state.prevInputs = arr.slice(Math.max(arr.length - 10, 0))
}

/** Replaces the page's HTMLElement.prototype.focus with our own, onPageFocus */
function hijackPageFocusFunction(win = window): void {
    hijackPagePrototypeFunction(
        win,
        "HTMLElement",
        "focus",
        onPageFocus,
    )
}

const focusListenerDocs = new WeakSet()
// Use force to re-add listeners after document.open, which removes them but keeps the same document object
export function setupFocusHandler(doc = document, onFocus?: () => void, force = false): void {
    const win = doc?.defaultView
    if (!win || (!force && focusListenerDocs.has(doc))) return
    let focusoutTimer = 0

    const blurOnce = e => {
        if (shouldExitInsertMode(contentState.mode, false)) {
            contentState.mode = "normal"
        }
        e.target.removeEventListener("blur", blurOnce)
    }

    // Handles when a user selects an input
    const setFocus = elem => {
        win.clearTimeout(focusoutTimer)
        if (isTextEditable(elem)) {
            LAST_USED_INPUT = elem
            setInput(elem)
            if (shouldEnterInsertMode(contentState.mode, true)) {
                contentState.mode = (config.get("insertoverridemode") || "insert")
            }
            elem.addEventListener("blur", blurOnce)
        } else if (shouldExitInsertMode(contentState.mode, false)) {
            contentState.mode = "normal"
        }
        onFocus?.()
    }
    const knownRoot = new WeakSet()
    const listen = root => {
        root.addEventListener("focusin", handler)
        knownRoot.add(root)
    }
    const handler = e => {
        let elem = e.target as HTMLElement
        const r = elem.openOrClosedShadowRoot
        if (!r) {
            setFocus(elem)
            return
        }
        if (knownRoot.has(r)) {
            // r[handler] will handle it
            return
        }
        while (elem.openOrClosedShadowRoot) {
            try {
                listen(elem.openOrClosedShadowRoot)
                elem = elem.openOrClosedShadowRoot.activeElement as HTMLElement
            } catch {
                // Inaccessible closed shadow
                knownRoot.add(r)
                break
            }
            if (!elem) return
        }
        setFocus(elem)
    }

    listen(doc)
    // Wait for any replacement focus to settle before reading activeElement.
    if (onFocus)
        doc.addEventListener("focusout", () => {
            focusoutTimer = win.setTimeout(onFocus)
        })
    focusListenerDocs.add(doc)

    // Run handler immediately if the newly found frame has focus
    if (doc.hasFocus() && doc.activeElement) {
        handler({ target: doc.activeElement })
    }

    // Handles when the page tries to select an input
    if (inContentScript()) {
        hijackPageFocusFunction(win)
    }
}

// CSS selectors. More readable for web developers. Not dead. Leaves browser to care about XML.
export const HINTTAGS_selectors = `
input:not([type=hidden]):not([disabled]),
a,
area,
button,
details,
iframe,
label,
select,
summary,
textarea,
[onclick],
[onmouseover],
[onmousedown],
[onmouseup],
[oncommand],
[role='link'],
[role='button'],
[role='checkbox'],
[role='combobox'],
[role='listbox'],
[role='listitem'],
[role='menuitem'],
[role='menuitemcheckbox'],
[role='menuitemradio'],
[role='option'],
[role='radio'],
[role='scrollbar'],
[role='slider'],
[role='spinbutton'],
[role='tab'],
[role='textbox'],
[role='treeitem'],
[class*='button'],
[tabindex]
`

// Selectors denoting elements where it makes sense to filter them by their
// text
export const HINTTAGS_filter_by_text_selectors = `
input:not([type=hidden]):not([disabled]),
a,
textarea,
button,
select,
[class*='button']
`

export const HINTTAGS_img_selectors = `
img,
[src]
`

export const HINTTAGS_anchor_selectors = `
[id],
[name]
`

export const HINTTAGS_killable_selectors = `
header,
footer,
nav,
span,
div,
iframe,
img,
button,
article,
summary
`

/** CSS selector for elements which point to a saveable resource
 */
export const HINTTAGS_saveable = `
[href]:not([href='#'])
`

export type HintSelectorCategory =
    | "clickable"
    | "filterbytext"
    | "img"
    | "anchor"
    | "killable"
    | "saveable"

const hintCategoriesToDefaultSelectors = {
    clickable: HINTTAGS_selectors,
    filterbytext: HINTTAGS_filter_by_text_selectors,
    img: HINTTAGS_img_selectors,
    anchor: HINTTAGS_anchor_selectors,
    killable: HINTTAGS_killable_selectors,
    saveable: HINTTAGS_saveable,
}

/** Get user-configurable hint selectors if they exist.
 *  Combine or extend defaults depending on "hintselectorsbehavior" setting.
 */
export function hintSelectors(hintType: HintSelectorCategory = "clickable") {
    const configSelectors = config.get("hintselectors", hintType)
    if (configSelectors === "default") return hintCategoriesToDefaultSelectors[hintType]
    return config.get("hintselectorsbehavior", hintType) === "extend"
        ? hintCategoriesToDefaultSelectors[hintType] + "," + configSelectors
        : configSelectors
}

/** Get array of "anchors": elements which have id or name and can be addressed
 * with the hash/fragment in the URL
 */
export function anchors(includeInvisible = false) {
    return getElemsBySelector(hintSelectors("anchor"), [
        isVisibleFilter(includeInvisible),
    ])
}

export const enum TabTarget {
    CurrentTab,
    NewTab,
    NewBackgroundTab,
    NewWindow,
}

const tabTargetToModifierKey = {
    [TabTarget.CurrentTab]: {},
    [TabTarget.NewTab]: { ctrlKey: true, shiftKey: true },
    [TabTarget.NewBackgroundTab]: { ctrlKey: true },
    [TabTarget.NewWindow]: { shiftKey: true },
}

/** if `target === _blank` clicking the link is treated as opening a popup and is blocked. Use webext API to avoid that. */
export function simulateClick(
    target: HTMLElement,
    tabTarget: TabTarget = TabTarget.CurrentTab,
) {
    // target can be set to other stuff, and we'll fail in annoying ways.
    // There's no easy way around that while this code executes outside of the
    // magic 'short lived event handler' context.
    //
    // OTOH, hardly anyone uses that functionality any more.
    const href =
        target instanceof SVGAElement
            ? target.href.animVal
            : (target as HTMLAnchorElement).href
    let usePopupBlockerWorkaround = href && (
        (target as HTMLAnchorElement).target === "_blank" ||
        (target as HTMLAnchorElement).target === "_new")
    if (href?.startsWith("file:")) {
        // file URLS cannot be opend with browser.tabs.create
        // see https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/create#url
        // still create a new tab
        if (tabTarget === TabTarget.CurrentTab && usePopupBlockerWorkaround) {
            tabTarget = TabTarget.NewTab
        }
        usePopupBlockerWorkaround = false
    }
    if (usePopupBlockerWorkaround) {
        // Try to open the new tab in the same container as the current one.
        activeTabContainerId().then(containerId => {
            if (containerId)
                openInNewTab(href, {
                    related: true,
                    cookieStoreId: containerId,
                })
            else
                openInNewTab(href, {
                    related: true,
                })
        })
    } else {
        if (target instanceof HTMLDetailsElement) {
            target.open = !target.open
        }
        mouseEvent(target, "click", tabTargetToModifierKey[tabTarget])
        // DOM.focus has additional logic for focusing inputs
        focus(target)
    }
}

/** Recursively resolves an active shadow DOM element. */
export function deepestShadowRoot(sr: ShadowRoot | null): ShadowRoot | null {
    if (sr === null) return sr
    let shadowRoot = sr
    while ((shadowRoot.activeElement as HTMLElement)?.openOrClosedShadowRoot != null) {
        try {
            shadowRoot = (shadowRoot.activeElement as HTMLElement).openOrClosedShadowRoot
        } catch {
            // Restricted shadow, may not be able to access its properties
            break
        }
    }
    return shadowRoot
}

/** Return the active element, within shadow DOMs or iframes if necessary. */
export function activeElement(elem = document.activeElement) {
    while (elem !== null) {
        while ((elem as HTMLElement).openOrClosedShadowRoot !== null) {
            try {
                elem = (elem as HTMLElement).openOrClosedShadowRoot.activeElement
            } catch {
                // Restricted shadow root, can't access activeElement property
                return elem
            }
            if (!elem) return null
        }
        if (elem.tagName !== "IFRAME") return elem
        // Search within iframes if they're accessible
        try {
            const iframeActiveElem = (elem as HTMLIFrameElement).contentDocument.activeElement
            if (!iframeActiveElem) return elem
            elem = iframeActiveElem
        } catch (e) {
            return elem
        }
    }
}

export function elementHasFocus(element: HTMLElement) {
    let elem = document.activeElement
    while (elem !== null) {
        if (elem === element)
            return true
        while ((elem as HTMLElement).openOrClosedShadowRoot !== null) {
            try {
                elem = (elem as HTMLElement).openOrClosedShadowRoot.activeElement
                if (elem === element)
                    return true
            } catch {
                // Restricted shadow root, can't access activeElement property
                return false
            }
            if (!elem) return false
        }
        if (elem.tagName !== "IFRAME") return false
        // Search within iframes if they're accessible
        try {
            const iframeActiveElem = (elem as HTMLIFrameElement).contentDocument.activeElement
            if (!iframeActiveElem) return false
            elem = iframeActiveElem
        } catch (e) {
            return false
        }
    }
    return elem === element
}

export function getElementCentre(el) {
    const pos = el.getBoundingClientRect()
    return { x: 0.5 * (pos.left + pos.right), y: 0.5 * (pos.top + pos.bottom) }
}

export function getAbsoluteCentre(el) {
    const pos = getElementCentre(el)
    let frame = el.ownerDocument.defaultView.frameElement
    while (frame) {
        const framePos = frame.getBoundingClientRect()
        pos.x += framePos.left
        pos.y += framePos.top
        frame = frame.ownerDocument.defaultView.frameElement
    }
    return {
        x: pos.x + (window as any).mozInnerScreenX,
        y: pos.y + (window as any).mozInnerScreenY,
    }
}

/**
 * Get an element's first clientRect with padding/border removed.
 */
export function getContentRect(el: Element) {
    const clientRect = el.getClientRects()[0]

    if (!clientRect) return null

    const styles = getComputedStyle(el)
    const x = clientRect.left + parseFloat(styles.paddingLeft) + parseFloat(styles.borderLeftWidth)
    const y = clientRect.top + parseFloat(styles.paddingTop) + parseFloat(styles.borderTopWidth)

    return new DOMRect(
        x,
        y,
        clientRect.right - parseFloat(styles.paddingRight) - parseFloat(styles.borderRightWidth) - x,
        clientRect.bottom - parseFloat(styles.paddingBottom) - parseFloat(styles.borderBottomWidth) - y,
    )
}

function rectIntersection(...rects: DOMRect[]): DOMRect {
    const first = rects.pop()
    const a = new DOMRect(
        first.x,
        first.y,
        first.width,
        first.height,
    )

    for (const b of rects) {
        const x = Math.max(a.x, b.x)
        const y = Math.max(a.y, b.y)
        const right = Math.min(a.right, b.right)
        const bottom = Math.min(a.bottom, b.bottom)
        if (x >= right || y >= bottom)
            return new DOMRect(0, 0, 0, 0)
        a.x = x
        a.y = y
        a.width = right - x
        a.height = bottom - y
    }
    return a
}

export function getFrameRects() {
    const frames2Rects = new Map()
    const frames2Offsets = new Map()
    const contentWins2Rects = new Map()
    const contentWins2Offsets = new Map()
    getAllDocumentFrames().forEach(f => {
        const { offset, crop } =  visibleFrameRect(f)
        frames2Rects.set(f, crop)
        frames2Offsets.set(f, offset)
        contentWins2Rects.set(f.contentWindow, crop)
        contentWins2Offsets.set(f.contentWindow, offset)
    })
    // TODO: figure out what you actually need to return
    return {
        contentWins2Rects,
        contentWins2Offsets,
        frames2Rects,
        frames2Offsets,
    }
}

/**
 * Return the rectangle representing the visible portion of an iframe in that iframe's contentWindow's coordinate space.
 *
 * Also return the absolute top-left position of the iframe in the top window.
 *
 * I thought this was necessary to discard cropped elements in getVisibleElements.
 * Looks like I was mistaken! Could this still be useful?
 */
export function visibleFrameRect(frame: HTMLFrameElement) {
    getAllDocumentFrames()
    const nest = [frame]
    let parent = frameParents.get(frame)
    while (parent) {
        nest.push(parent)
        parent = frameParents.get(parent)
    }

    let visible = new DOMRect(
        0,
        0,
        frame.ownerDocument.defaultView.innerWidth,
        frame.ownerDocument.defaultView.innerHeight
    )

    const offset = { x: 0, y: 0 }
    for (const f of nest) {
        const win = f.ownerDocument.defaultView
        const r = getContentRect(f)
        offset.x += r.x
        offset.y += r.y
        visible.x += r.x
        visible.y += r.y
        visible = rectIntersection(
            r,
            new DOMRect(0, 0, win.innerWidth, win.innerHeight),
            visible,
        )
    }

    visible.x -= offset.x
    visible.y -= offset.y

    return { crop: visible, offset }
}
