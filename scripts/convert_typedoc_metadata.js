#!/usr/bin/env node

const fs = require("fs")

const TYPEDOC_SCHEMA_VERSION = "2.0"
const METADATA_VERSION = 1
const KIND = { Module: 2, Function: 64, Class: 128 }

const compareNames = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const sortedRecord = entries =>
    Object.fromEntries(entries.sort(([a], [b]) => compareNames(a, b)))

// Docs are displayed as plain text, so remove the markdown which doesn't read well as is.
// Backticks and bullets do, so they stay.
function stripMarkdown(text) {
    const code = []
    const stash = content => `\0${code.push(content) - 1}\0`
    return text
        .replace(/^[ \t]*```.*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/gm, (_, content) => stash(content))
        .replace(/`[^`\n]+`/g, stash)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/^#{1,6}[ \t]+/gm, "")
        .replace(/\[\[([^\]\n]+)\]\]/g, "$1")
        .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
        .replace(/\*\*(\S|\S.*?\S)\*\*/g, "$1")
        .replace(/\0(\d+)\0/g, (_, i) => code[i])
}

function convertMetadata(project) {
    if (project.schemaVersion !== TYPEDOC_SCHEMA_VERSION)
        throw new Error(
            `Unsupported TypeDoc schemaVersion ${JSON.stringify(project.schemaVersion)}; expected ${TYPEDOC_SCHEMA_VERSION}`,
        )

    const reflections = {}
    const collect = value => {
        if (!value || typeof value !== "object") return
        if (Array.isArray(value)) return value.forEach(collect)
        if (value.id !== undefined) reflections[value.id] = value
        Object.values(value).forEach(collect)
    }
    collect(project)

    const accessor = node => node?.getSignature || node?.setSignature
    const memberType = node => node?.type || accessor(node)?.type
    const partsText = parts =>
        (parts || []).map(part => part.text || "").join("")
    const parseFlags = comment =>
        (comment?.blockTags || [])
            .filter(tag => tag.tag === "@flag")
            .map(tag => {
                const text = partsText(tag.content).trim()
                const [flagText] = text.split(/\r?\n[ \t]*\r?\n/, 1)
                const m = /^(-\S+)[ \t]+([^\n]+)\n*([\s\S]*)$/.exec(flagText)
                if (!m) return undefined
                const [, flag, short, elaboration] = m
                return {
                    flag,
                    short,
                    elaboration: elaboration.trim(),
                    // TypeDoc gives a tag everything up to the next one,
                    // but past the first blank line it's part of the main text
                    trailing: text.slice(flagText.length).trim(),
                }
            })
            .filter(Boolean)
    const commentText = comment => {
        let text = partsText(comment?.summary).replace(/\n+$/, "")
        let separator = "\n\n"
        for (const { flag, short, trailing } of parseFlags(comment)) {
            text += `${separator}${flag} ${short}`
            if (trailing) text += `\n\n${trailing}`
            separator = trailing ? "\n\n" : "\n"
        }
        return stripMarkdown(text).trim()
    }
    const argFlags = comment =>
        Object.fromEntries(
            parseFlags(comment).map(({ flag, short, elaboration }) => [
                flag,
                {
                    short: stripMarkdown(short),
                    description: stripMarkdown(
                        elaboration ? `${short}\n\n${elaboration}` : short,
                    ),
                },
            ]),
        )

    const normalizeParameter = (parameter, resolving) => ({
        name: parameter.name,
        type: normalizeType(parameter.type, resolving),
        ...(parameter.flags?.isRest ? { flags: { isRest: true } } : {}),
    })

    const normalizeType = (type, resolving = new Set()) => {
        if (!type) return { type: "intrinsic", name: "any" }
        if (
            type.type === "reference" &&
            typeof type.target === "number" &&
            !type.typeArguments?.length &&
            reflections[type.target]?.type &&
            !resolving.has(type.target)
        ) {
            const next = new Set(resolving)
            next.add(type.target)
            return normalizeType(reflections[type.target].type, next)
        }

        switch (type.type) {
            case "intrinsic":
                return { type: "intrinsic", name: type.name }
            case "array":
                return {
                    type: "array",
                    elementType: normalizeType(type.elementType, resolving),
                }
            case "tuple":
                return {
                    type: "tuple",
                    elements: (type.elements || []).map(element =>
                        normalizeType(element, resolving),
                    ),
                }
            case "union":
                return {
                    type: "union",
                    types: (type.types || []).map(member =>
                        normalizeType(member, resolving),
                    ),
                }
            case "literal":
                return { type: "literal", value: type.value }
            case "reference":
                return {
                    type: "reference",
                    name: type.name,
                    ...(type.typeArguments?.length
                        ? {
                              typeArguments: type.typeArguments.map(argument =>
                                  normalizeType(argument, resolving),
                              ),
                          }
                        : {}),
                }
            case "reflection": {
                const source = type.declaration || {}
                const declaration = {}
                const signature = source.signatures?.[0]
                if (signature)
                    declaration.signatures = [
                        {
                            parameters: (signature.parameters || []).map(
                                parameter =>
                                    normalizeParameter(parameter, resolving),
                            ),
                            type: normalizeType(signature.type, resolving),
                        },
                    ]

                const children = (source.children || [])
                    .map(child => {
                        const type = memberType(child)
                        return type
                            ? {
                                  name: child.name,
                                  type: normalizeType(type, resolving),
                              }
                            : undefined
                    })
                    .filter(Boolean)
                    .sort((a, b) => compareNames(a.name, b.name))
                if (children.length) declaration.children = children

                const indexSignatures = (source.indexSignatures || []).map(
                    signature => ({
                        type: normalizeType(signature.type, resolving),
                    }),
                )
                if (indexSignatures.length)
                    declaration.indexSignatures = indexSignatures
                return { type: "reflection", declaration }
            }
            default:
                return { type: "intrinsic", name: "any" }
        }
    }

    const modules = Object.fromEntries(
        (project.children || [])
            .filter(node => node.kind === KIND.Module)
            .map(node => [
                (node.name || "").replace(/^"|"$/g, "").replace(/\\/g, "/"),
                node,
            ]),
    )
    const excmds = modules.excmds
    const configClass = modules["lib/config"]?.children?.find(
        node => node.kind === KIND.Class && node.name === "default_config",
    )
    if (!excmds || !configClass)
        throw new Error("TypeDoc output is missing excmds or default_config")

    const commands = sortedRecord(
        (excmds.children || [])
            .filter(node => node.kind === KIND.Function)
            .map(node => {
                const signature = node.signatures?.[0]
                const comment = signature?.comment || node.comment
                const flags = argFlags(comment)
                return [
                    node.name,
                    {
                        doc: commentText(comment),
                        params: (signature?.parameters || []).map(parameter =>
                            normalizeParameter(parameter),
                        ),
                        ...(Object.keys(flags).length ? { flags } : {}),
                    },
                ]
            }),
    )
    const settings = sortedRecord(
        (configClass.children || []).map(node => [
            node.name,
            {
                doc:
                    commentText(accessor(node)?.comment) ||
                    commentText(node.comment),
                type: normalizeType(memberType(node)),
            },
        ]),
    )

    return { version: METADATA_VERSION, commands, settings }
}

module.exports = { convertMetadata, METADATA_VERSION, TYPEDOC_SCHEMA_VERSION }

if (require.main === module) {
    const file = process.argv[2]
    if (!file) throw new Error("Usage: convert_typedoc_metadata.js FILE")
    const metadata = convertMetadata(JSON.parse(fs.readFileSync(file, "utf8")))
    fs.writeFileSync(file, JSON.stringify(metadata))
}
