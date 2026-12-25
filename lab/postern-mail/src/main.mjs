#!/usr/bin/env node
// node postern-mail.mjs           the app, for you
// node postern-mail.mjs server    a mail server, for a group
if (process.argv[2] === 'server') { const { main } = await import('./post.mjs'); await main(process.argv.slice(3)) } else await import('./bridge.mjs')
