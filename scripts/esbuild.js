const esbuild = require('esbuild')

for (let f of ["content", "background", "help", "newtab", "reader", "commandline_frame", "qrCodeGenerator", "browser_action_popup"]) {
        esbuild.build({
        entryPoints: [`src/${f}.ts`],
        bundle: true,
        sourcemap: true,
        target: "firefox68",
        logOverride: { "direct-eval": "silent" }, // we need eval for :js etc.
        outfile: `buildtemp/${f}.js`,
    }).catch(() => process.exit(1))
}
