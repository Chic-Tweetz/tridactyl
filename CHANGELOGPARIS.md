# Paris changelog

# Release 2026-28-12

- New features
    - `:toast` displays messages, warnings, errors and per-tab or global statuses outside of the cmdline. Also available as `tri.toast`. Macro recording uses these now
    - Errors are displayed in toasts by default, use `:set printerrorsin cmdline` for the old behaviour
    - The mode indicator now lives with the toasts: custom themes should position `.TridactylToastHost` instead of `.TridactylStatusIndicator`

- Bug fixes
    - More robust handling of pages calling `document.open`/`write`, including no longer ending up with two cmdline iframes fighting for focus

# Release 2026-16-12

- New features
    - `:hint -O` to hint as if using `:set hinthideobscured true`
    - `tri.dom.wrapTextInput` creates a proxy to call editor commands with any given input
    - Changed page hijackers to use `wrappedJSObject` instead of `window.eval` which can be blocked - things like JS hints work in more places

# Release 2026-09-12

- New features
    - `:repeat` will repeat excmds executed in private tabs (only in that same tab)

- Bug fixes
    - `:set [no|inv]...` and `:seturl [no|inv]...` completions will display matches for settings including the query, not just prefixed by it (queries without a VIM prefix already behave this way)
    - More robust cmdline focusing when the page fights for focus. Opening the inbox overlay on app.discord.com was causing the CLI to not get focus but appears to work now

# Release 2026-08-12

- New features
    - `:bind` and `:bindurl` will display excmd completions after typing a key sequence
    - `:hint -.` option added to record hinting as a single exstr for a macro. If not used, macro playback will wait for hinting to conclude before continuing

- Bug fixes
    - Macros largely moved to background so commands can be recorded/played back with different tabs/windows, for instance `:tabclose` or `:tabopen ...` should work

# Release 2026-05-12

- New features
    - `:macrorecord` & `:macroplay` bound to `q` and `@` by default: record macros as a series of excmds. Hinting will be stored as a single immediate `:hint -! ...` command
    - `:focusinput` will try to focus different elements when inputs fail to focus

- Bug fixes
    - `:bindurl` binds will work for pages with 3+ matches (issue ([#5573](https://github.com/tridactyl/tridactyl/issues/5573)) and fix ([#5574](https://github.com/tridactyl/tridactyl/issues/5574)))
    - the cmdline will no longer flicker from default theme to custom theme on first load (usually only noticeable with `:set noiframe lazy`)
    - the cmdline will no longer be occasionally offset by ~1px when first opened

# Release 2026-11-11

- New features
    - `:seturl [url] lateinjection true` added as a potential alternative to `:seturl [url] superignore true` for problematic sites ([#5568](https://github.com/tridactyl/tridactyl/issues/5568))
    - `:find` completions will no longer shrink to reveal obscured results, instead the iframe will be moved up or down ([#5560](https://github.com/tridactyl/tridactyl/issues/5560))

- Bug fixes
    - `nmode` can be properly exited by pressing escape

# Release 2026-10-24

- New features
    - should try to keep find results visible behind cmdline completions when tabbing through `:find`
    - mostly merged a lot of master changes, let's hope nothing broke

# Release 2026-10-07

- Bug fixes
    - :jsonview (used by :viewconfig) will open a normal window if using a container or private tab instead of failing to open the created blob URL
    - When HUD elements are restored after `document.write` or `document.open` calls, the HUD should now be visible if popover was used (e.g. hinting)
    - Hints for elements inside nested iframes should be correctly positioned

# Release 2026-09-22

- New features
    - `:set` and `:get` commands can be passed keys with quotes or escaped spaces or dots
    - `:set insertoverridemode [mode]` sets the mode that will be switched to automatically when focusing a text-ediable element
    - `:setmode [mode] insertenterauto false` replaces `:set noinsertmodes [modesarray]`

- Bug fixes
    - HUD popover will work for newly added elements (hinting mainly)
    - Commandline input should no longer be randomly big sometimes

# Release 2026-09-18

- WIP, should go back and remember what I've done

- New features

    - This changelog!
    - `:hint -Q` "rehint" rapid hinting - refreshes/gets new elements per hint
    - `:hint -Qd [delay]` "rehint" rapid hinting with a delay in ms
    - `:hint -/` searches for hint text
    - `:hint -j` include JS hints when `hintselectorsincludejs` is false
    - `:hint -jj` invert `hintselectorsincludejs` setting
    - `:hint -n` override `hintnames` setting
    - `:hint -chars [chars]` override `hintchars` setting
    - `:hint -m [mode]` override `hintfiltermode` setting
    - `:hint hud` hint only elements in Tridactyl's HUD
    - `:hint +hud` include elements in Tridactyl's HUD when hinting
    - better `:set` and related completions
    - set booleans with VIM-like syntax, including "no" & "inv" prefixes and "!" postfix.
    - `:set abool` = `:set abool true`
    - `:set noabool` = `:set abool false`
    - `:set nodeep.nested.bool` = `:set deep.nested.bool false`
    - `config.getWithURL` can be supplied any URL to get a config setting from
    - `config.getURLWithSources` can be used to find which subconfig URL a setting is from. This is used to display subconfig URLs in whichkey
    - `:find [--private]` flag stops searches being added to command history
    - `:setpush` and `:setpop` helpers for working with array config settings
    - `:js [-rbc]` or `[-sbc]` flags for background caching (and content caching with `-s`, `:js [-sc]`)

- Bug fixes

    - instances where hinting, scrolling or DOM's "hintworthy JS elems" threw errors due to dead elements fixed by wrapping elements in `weakRef`s
    - hint tag "deOverlapping" speed up
    - `:unset` and `:reset` should always work

- Miscellaneous

    - updates to key trie parsing and whichkey to pass old keyseq tests
    - repeat key events from held keys won't break key sequences
    - tokyonight theme now shows headers, putting them below completions

# Release 2026-08-28

- New features

    - Merged exversion_2 branch
    - UI elements all live in a HUD, an iframe or a div inside a shadow DOM
    `:set hudnoiframe` to not use an iframe. See hud.ts. Module is also in `tri.hud`
    - `:tab` with no args switches to the last tab in the current window
    - `:taball` with no args switches to the previous window or the previous tab in the current window failing that

- Miscellaneous

    - hide offscreen hints rather than cluttering the screen
