import * as messaging from "@src/lib/messaging"

const globalStatusToasts = {}

export function setGlobalStatusToast(id: string, text: string) {
    globalStatusToasts[id] = text
    messaging.messageActiveTab("toast_content", "status", [text, id, true])
}

export function clearGlobalStatusToast(id: string) {
    delete globalStatusToasts[id]
    messaging.messageActiveTab("toast_content", "clearByQuery", ["#" + id])
}

export function getGlobalStatusToasts() {
    return globalStatusToasts
}

export function getGlobalStatusToast(id: string) {
    return globalStatusToasts[id]
}
